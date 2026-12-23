"""Fit three complementary bands on the *rendered* neural voice.

Precompute the complex spectra of each filter output. Their cross powers
allow differentiation through the filtered signal including phase overlap,
without running a full synthesizer or an FFT per optimization step.
"""
import subprocess
from zipfile import ZipFile

import numpy as np
from scipy.signal import lfilter
import torch
from torch import nn

from bake_audio import RATE, load


def examples(crashes, drums):
    with ZipFile(crashes) as z:
        for i, folder in enumerate(('B20', 'B10', 'B8_new')):
            yield i, [folder.split('_')[0].lower()], [
                load(z, f'/{folder}/{k}.wav') for k in range(1, 11)]
    with ZipFile(drums) as z:
        for force, offset, velocity in [('hard', 3, '0.9'), ('soft', 8, '0.25')]:
            for i, (name, kind, zone) in enumerate((
                ('Ride', 'ride', 'bow'), ('Ride Bell', 'ride', 'bell'),
                ('China', 'china', 'edge'), ('Crash', 'splash', 'edge'),
                ('Open Hat', 'hihat', 'edge')
            )):
                # Splash borrows the crash waveform, but it is a different
                # instrument. No matching target for its response.
                if kind != 'splash':
                    yield i+offset, ['--instrument', kind, zone, velocity], [
                        load(z, f' - {name} ({force}).wav')]


def moments(x):
    # 20 x 100 ms plus a separate 30 ms window for the initial impact.
    frames = x[:, :RATE*2].reshape(len(x), 20, -1) * np.hanning(RATE//10)
    attack = np.zeros_like(frames[:, :1])
    n = round(.03*RATE)
    attack[:, 0, :n] = x[:, :n]*np.hanning(n)*np.sqrt((RATE//10)/n)
    z = np.fft.rfft(np.concatenate((attack, frames), axis=1))
    f = np.fft.rfftfreq(RATE//10, 1/RATE)
    products = (z[:, None]*z[None].conj()).real
    return np.stack([(products*w).sum(-1) for w in
                     (np.ones_like(f), f, f < 600, (f >= 600) & (f < 2500), f >= 2500)]).transpose(3,0,1,2)


def features(m):
    energy = m[:, :, :1].clamp(min=1e-8)
    norm = energy[:, 1:6].mean(1, keepdim=True)
    return torch.cat(((m[:, :, 1:2]/energy).clamp(min=1).log(),
                      (energy/norm).log(), (m[:, :, 2:]/norm+1e-7).clamp(min=1e-7).log()), -1)


def fit_response(crashes, drums, export, clock):
    gram, targets, indices = [], [], []
    for i, args, takes in examples(crashes, drums):
        pcm = np.frombuffer(subprocess.check_output(
            ['node', 'scripts/render-crash.mjs', *args, '--wash-only']), '<f4')
        poles = np.exp(-2*np.pi*np.array([500, 2200])/RATE)
        low, mid = [lfilter([1-p], [1, -p], pcm) for p in poles]
        gram.append(moments(np.stack((low, mid-low, pcm-mid))))
        ref = np.stack([moments(t[None])[:, :, 0, 0] for t in takes])
        targets.append(features(torch.tensor(ref)).quantile(.5, dim=0))
        indices.append(i)
    gram = torch.tensor(np.stack(gram), dtype=torch.float32)
    targets = torch.stack(targets).float()
    t = torch.cat((torch.tensor([.015]), (torch.arange(20)+.5)/10))
    flags = nn.functional.one_hot(torch.tensor(indices), 13).float()
    inputs = torch.cat((flags[:, None].expand(-1,21,-1),
                        clock(t)[None].expand(len(indices),-1,-1)), dim=-1)
    net = nn.Sequential(nn.Linear(17, 24), nn.Tanh(), nn.Linear(24, 24),
                        nn.Tanh(), nn.Linear(24, 3))
    optimizer = torch.optim.AdamW(net.parameters(), lr=.006)
    for _ in range(1000):
        db = 8*net(inputs).tanh()
        gains = 10**(db/20)
        m = (gram*gains[:,:,None,:,None]*gains[:,:,None,None,:]).sum((-2,-1))
        error = features(m)-targets
        # Favour the trajectory of spectral brightness. Regularize amplitude
        # and temporal curvature so the network cannot chase individual beats.
        loss = (error.square()*torch.tensor([12., .15, .06, .06, .06])).mean()
        loss += .0006*db.square().mean() + .006*db.diff(n=2, dim=1).square().mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    print('response loss', float(loss.detach()))
    export(net, 'responseNet')
