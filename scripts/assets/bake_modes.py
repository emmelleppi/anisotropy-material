"""Reduced shallow-shell FEM for an 18 inch B20 crash. SI units throughout.

Separate azimuthal harmonics cos(m theta); cubic Hermite displacement w and
piecewise linear in-plane displacements u, v. Eliminate in-plane motion
statically (low bending branch). The mounting hole is simply supported in w,
the outer edge is free. No residual stresses or acoustic loading.
"""
import json
from pathlib import Path

import numpy as np
from scipy.linalg import eigh, solve


R, HOLE, BELL = 0.2286, 0.00635, 0.23 * 0.2286
E, NU, RHO = 110e9, 0.34, 8700
MASS = 1.983 * 0.9**2
ORDERS, BRANCHES = 32, 8
TAPERS = (0, 0.7, 1)
BOWS = (0.06, 0.13, 0.2)
# Dimensionless sheet thickness h/R relative to the reference. At fixed
# shape and Poisson ratio the frequency scale outside this grid is c/R.
GAUGES = (0.58, 1, 1.6, 2.6, 4.9)
ELASTICITY = E / (1 - NU**2) * np.array([[1, NU, 0], [NU, 1, 0], [0, 0, (1 - NU) / 2]])


def solve_modes(m, taper, elements, *, bow=0.13, bell=BELL, height=0.23,
                curve='round', flange=R, gauge=1):
    # Evaluate all quadrature points at once. Each element has 8 local DOFs.
    h = (R - HOLE) / elements
    points, weights = np.polynomial.legendre.leggauss(4)
    x = np.tile((1 + points) / 2, elements)[:, None]
    r = HOLE + h * (np.repeat(np.arange(elements), len(points))[:, None] + x)
    # Derivatives of profile.ts: parabolic bow, optional upturned rim and
    # three bell cross sections. Height and bow are relative to their radii.
    slope = -2 * bow * r / R * np.where(r > flange, -1.8, 1)
    if bell:
        s = np.minimum(1, r / bell)
        if curve == 'cone':
            gradient = np.where(s > 0.5, -2, 0)
        else:
            p = 4 if curve == 'flat' else 2
            gradient = -p * s**(p-1) * (0.65 + 0.7 * (1 - s**p))
        slope += height * gradient * (r < bell)
    area = (np.tile(weights, elements)[:, None] * h / 2) * r
    thickness = 1 - 0.55 * taper * np.clip((r - bell) / (flange - bell), 0, 1)
    thickness *= gauge * MASS / (2 * np.pi * RHO * (area * thickness * np.hypot(1, slope)).sum())

    z = x * 0
    one = z + 1
    w = np.hstack([1-3*x**2+2*x**3, x-2*x**2+x**3, 3*x**2-2*x**3, x**3-x**2, z,z,z,z])
    dw = np.hstack([6*x*(x-1), 1-4*x+3*x**2, 6*x*(1-x), 3*x**2-2*x, z,z,z,z]) / h
    ddw = np.hstack([12*x-6, 6*x-4, 6-12*x, 6*x-2, z,z,z,z]) / h**2
    u = np.hstack([z,z,z,z,1-x,z,x,z])
    du = np.hstack([z,z,z,z,-one,z,one,z]) / h
    v, dv = np.roll(u, 1, axis=1), np.roll(du, 1, axis=1)
    bending = [ddw, dw/r-m*m*w/r**2, -2*m*(dw-w/r)/r]
    membrane = [du+slope*dw, (u+m*v)/r, dv-v/r-m*(u+slope*w)/r]

    def stiffness(rows, scale):
        b = np.stack(rows, axis=1)
        return (b.transpose(0, 2, 1) @ ELASTICITY @ b) * scale[:, :, None]

    n = 2 * (elements + 1)
    indices = 2 * np.arange(elements)[:, None] + np.r_[0:4, n:n+4]

    def assemble(local):
        mat = np.zeros((2*n, 2*n))
        np.add.at(mat, (indices[:, :, None], indices[:, None, :]),
                  local.reshape(elements, -1, 8, 8).sum(axis=1))
        return mat

    k = assemble(stiffness(bending, area*thickness**3/12) + stiffness(membrane, area*thickness))
    mass = assemble((w * (RHO*area*thickness))[:, :, None] * w[:, None, :])
    # Remove the rigid in-plane rotation (m=0) or translation (m=1).
    free = np.arange(n, 2*n)
    if m == 0:
        free = free[::2]
    elif m == 1:
        free = free[1:]
    cross = k[1:n, free]
    relaxed = solve(k[np.ix_(free, free)], cross.T, assume_a='pos')
    reduced = k[1:n, 1:n] - np.einsum('ij,jk->ik', cross, relaxed)
    ev, vectors = eigh(reduced, mass[1:n, 1:n], subset_by_index=[0, BRANCHES-1])
    assert np.all(ev > 0)
    shapes = np.vstack([np.zeros((1, BRANCHES)), vectors[1::2]])
    shapes /= np.max(abs(shapes), axis=0)
    shapes *= np.sign(shapes[-1])
    return np.sqrt(ev)/(2*np.pi), shapes[::elements//32].T


def bake():
    rows = []
    sensitivities = []
    # Two coupled grids sharing one centre. Store the second as a ratio
    # to avoid counting the reference frequency twice.
    variants = [dict(flange=f, curve=c, bell=R*r, height=h)
                for f in (R, 0.84*R) for c in ('round','flat','cone')
                for r in (0.16, 0.23, 0.30) for h in (0.12, 0.23, 0.34)]
    variants += [dict(bell=0, flange=f) for f in (R, 0.84*R)]
    for m in range(ORDERS):
        grid = [solve_modes(m,t,160,bow=b,gauge=g)
                for g in GAUGES for b in BOWS for t in TAPERS]
        sets = grid[12:15]
        freq = np.array([result[0] for result in grid])
        ratios = np.array([solve_modes(m, 0.7, 160, **v)[0]/sets[1][0] for v in variants])
        assert np.isfinite(ratios).all() and (ratios > 0).all()
        if m in (0, 2, 3, 8, 18, 24, 31):
            fine, _ = solve_modes(m, 0.7, 320)
            print(m, sets[1][0].round(1), 'mesh error', np.max(abs(sets[1][0]/fine-1)))
            assert np.max(abs(sets[1][0]/fine-1)) < 0.03
        for i in range(BRANCHES):
            sensitivities.append(ratios[:, i].round(5).tolist())
            rows.append([m, i, *freq[:,i].round(3).tolist(),
                         *np.rint(np.concatenate([shapes[i] for _, shapes in sets])*1000).astype(int).tolist()])
    out = Path('src/configurator/shellModes.json')
    out.write_text('[\n' + ',\n'.join('  '+json.dumps(row) for row in rows) + '\n]\n')
    out.with_name('shellSensitivity.json').write_text(json.dumps(sensitivities))


if __name__ == '__main__':
    bake()
