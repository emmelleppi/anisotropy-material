"""Fit the noise synthesizer on isolated hits, never on evaluation WAVs.

Inputs follow CYM2 order. The four time coordinates resolve the impact, bloom
and long decay without an autoregressive state or a sample-rate neural loop.
"""
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

import numpy as np
import torch
from torch import nn

from bake_audio import RATE, decompose, load


def sources(crashes, drums):
    tracks = []
    with ZipFile(crashes) as z:
        for folder in ('B20', 'B10', 'B8_new'):
            strikes = [decompose(load(z, f'/{folder}/{i}.wav'), True)[2]
                       for i in range(1, 11)]
            tracks.append(np.median(strikes, axis=0))
    with ZipFile(drums) as z:
        for force in ('hard', 'soft'):
            for name in ('Ride', 'Ride Bell', 'China', 'Crash', 'Open Hat'):
                tracks.append(decompose(load(z, f' - {name} ({force}).wav'), False)[2])
    return torch.tensor(np.stack(tracks), dtype=torch.float32)


def clock(t):
    return torch.stack((torch.log1p(40*t)/3-1, t/2.5-1,
                        torch.exp(-t*24), torch.exp(-t*3)), dim=-1)


def export(net, name):
    # Linear weights are row-major signed int8, one scale per output.
    layers = []
    for layer in net:
        if not isinstance(layer, nn.Linear):
            continue
        w = layer.weight.detach()
        scale = w.abs().amax(dim=1).clamp(min=1e-8)/127
        quant = (w/scale[:, None]).round().to(torch.int8)
        layers.append(dict(weights=quant.flatten().tolist(), scale=scale.tolist(),
                           bias=layer.bias.detach().tolist()))
        layer.weight.data.copy_(quant*scale[:, None])
    out = Path(f'src/audio/{name}.json')
    out.write_text(json.dumps(layers, allow_nan=False))
    subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', str(out)], check=True)


def train(crashes, drums):
    torch.manual_seed(7241)
    torch.set_num_threads(1)
    amplitude = sources(crashes, drums)
    assert amplitude.shape == (13, 470, 64) and amplitude.isfinite().all()
    # log2(1 + A/floor) retains quiet tails without fitting padding noise.
    floor = 2**-18
    power = (amplitude/floor).square()
    time = clock(torch.arange(470)*256/RATE)
    net = nn.Sequential(nn.Linear(17, 48), nn.Tanh(), nn.Linear(48, 48),
                        nn.Tanh(), nn.Linear(48, 64))
    optimizer = torch.optim.AdamW(net.parameters(), lr=.007)
    steps = 2800
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, steps, eta_min=.0004)
    # Synthetic contact transitions: two independent sources add in power.
    # More frequent pairs represent varying velocity, alloy or radial position.
    pairs = torch.tensor([(i, i+5) for i in range(3, 8)] +
                         [(0, 1), (3, 4), (8, 9), (0, 3), (3, 6), (0, 11)])
    for step in range(steps):
        i = torch.randint(13, (512,))
        j = i.clone()
        i[:192], j[:192] = pairs[torch.randint(len(pairs), (192,))].T
        j[192:256] = torch.randint(13, (64,))
        frac = torch.rand(512, 1)
        frame = torch.randint(470, (512,))
        frame[:128] = torch.randint(60, (128,))
        mix = torch.lerp(nn.functional.one_hot(i, 13).float(),
                         nn.functional.one_hot(j, 13).float(), frac)
        target = torch.lerp(power[i, frame], power[j, frame], frac).sqrt()
        pred = net(torch.cat((mix, time[frame]), dim=1))
        # Backpropagate through the expected output power of the noise bank.
        # Keep both the spectral shape and overall energy of each frame.
        log_error = (pred-torch.log2(1+target)).square().mean()
        estimate = torch.exp2(pred.clamp(0, 16))-1
        def level(x):
            return torch.log2(1+x.square().mean(dim=1))
        loss = log_error + .15*(level(estimate)-level(target)).square().mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        schedule.step()
        if step % 700 == 0:
            print(step, float(loss.detach()))
    with torch.no_grad():
        inputs = torch.cat((torch.eye(13)[:, None, :].expand(-1,470,-1),
                            time[None].expand(13,-1,-1)), dim=-1)
        before = net(inputs)
        export(net, 'washNet')
        after = net(inputs)
        print('parameters', sum(p.numel() for p in net.parameters()),
              'int8 RMS change (log2)', (after-before).square().mean().sqrt().item())
        assert (after-before).abs().mean() < .1


if __name__ == '__main__':
    train(*sys.argv[1:])
    from train_response import fit_response
    fit_response(*sys.argv[1:], export, clock)
