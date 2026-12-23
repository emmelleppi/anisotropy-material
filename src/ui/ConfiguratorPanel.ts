import { acousticMatch, matchPresets, type SoundEngine, soundEngine } from '@configurator/acousticMatch';
import type { StrikeZone } from '@configurator/acoustics';
import { canPredict } from '@configurator/buildFeatures';
import builds from '@configurator/buildPresets.json';
import type { ConfiguratorStore } from '@configurator/ConfiguratorStore';
import { type CymbalSpec, createSpec, MAX_SEED, massLimits, specsEqual } from '@configurator/CymbalSpec';
import {
  ALLOYS,
  BELL_SHAPES,
  CYMBAL_TYPES,
  FINISHES,
  HAMMER_PATTERNS,
  INCH,
  LATHE_COVERAGES,
  LATHE_STYLES,
  SELECTABLE_TYPES,
  WEIGHT_CLASSES,
} from '@configurator/catalog';
import { deriveShape } from '@configurator/profile';
import { specFromQuery } from '@configurator/urlState';

export interface ConfiguratorPanelOptions {
  /** Named camera views offered as buttons */
  views: readonly string[];
  onView(name: string): void;
  /**
   * Reports where the centre of the area left free by the panel sits, as an offset in CSS pixels
   * from the centre of the window. Called whenever the panel opens, closes or is resized.
   */
  onLayout(shiftX: number, shiftY: number): void;
  /** Toggles the sound and returns whether it is now muted */
  onToggleMute(): boolean;
  sound: SoundEngine;
  onSound(mode: SoundEngine): void;
  onCompare(
    saved: CymbalSpec,
    savedEngine: SoundEngine,
    side: 'A' | 'B',
    zone: StrikeZone,
    match: boolean
  ): void;
  onStopComparison(): void;
  strikeVelocity: number;
  defaultVelocity: number;
  onVelocity(value: number): void;
}

type Labels<K extends string> = Record<K, string | { label: string }>;
type KeysOf<T> = { [K in keyof CymbalSpec]: CymbalSpec[K] extends T ? K : never }[keyof CymbalSpec];
/** Brings one control in line with the spec. */
type Sync = (spec: CymbalSpec) => void;

/** Below this width the panel starts closed so the cymbal is seen first. */
const COLLAPSE_BELOW = 760;

const labelOf = (entry: string | { label: string }): string =>
  typeof entry === 'string' ? entry : entry.label;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = ''
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Production UI of the configurator: plain HTML controls in the order a cymbal is made.
 * It only talks to the `ConfiguratorStore`, so it knows nothing about the renderer.
 */
export class ConfiguratorPanel {
  private readonly root = el('aside', 'panel');
  private readonly summary = el('p', 'panel__summary');
  private readonly syncs: Sync[] = [];
  private readonly store: ConfiguratorStore;
  private readonly unsubscribe: () => void;
  private readonly onLayout: ConfiguratorPanelOptions['onLayout'];
  private readonly resizeObserver: ResizeObserver;
  private nextId = 0;
  private readonly listeners = new AbortController();
  private stopComparison = () => {};
  private muted = false;

  constructor(parent: HTMLElement, store: ConfiguratorStore, options: ConfiguratorPanelOptions) {
    this.store = store;
    this.onLayout = options.onLayout;
    this.root.setAttribute('aria-label', 'Cymbal configurator');

    const body = el('div', 'panel__body');
    body.id = 'panel-body';
    const toggle = el('button', 'panel__toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', body.id);
    const setOpen = (open: boolean): void => {
      this.root.dataset.open = String(open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide' : 'Configure';
      body.hidden = !open;
      if (!open) this.stopComparison();
    };
    toggle.addEventListener('click', () => setOpen(this.root.dataset.open !== 'true'));

    const header = el('header', 'panel__header');
    const heading = el('div');
    heading.append(el('h1', 'panel__title', 'Cymbal'), this.summary);
    header.append(heading, toggle);

    body.append(
      this.section('Type & size', true, [
        this.choice('type', 'Type', SELECTABLE_TYPES),
        this.diameter(),
        this.select('weight', 'Weight', WEIGHT_CLASSES),
      ]),
      this.section('Bell & profile', false, [
        this.select('bellShape', 'Bell', BELL_SHAPES),
        this.range('bellSize', 'Bell size', (s) => s.bellShape !== 'none'),
        this.range('bellHeight', 'Bell height', (s) => s.bellShape !== 'none'),
        this.range('profile', 'Bow height'),
        this.range('taper', 'Taper to the edge'),
      ]),
      this.section('Alloy', false, [this.select('alloy', 'Metal', ALLOYS)]),
      this.section('Hammering', false, [
        this.select('hammerPattern', 'Pattern', HAMMER_PATTERNS),
        this.range('hammerDensity', 'Density', (s) => s.hammerPattern !== 'none'),
        this.range('hammerSize', 'Hammer size', (s) => s.hammerPattern !== 'none'),
        this.range('hammerDepth', 'Depth', (s) => s.hammerPattern !== 'none'),
        this.checkbox(
          'hammerBell',
          'Hammer the bell too',
          (s) => s.hammerPattern !== 'none' && s.bellShape !== 'none'
        ),
        this.button(
          'Hammer it again',
          () => this.store.update({ hammerSeed: Math.floor(Math.random() * (MAX_SEED + 1)) }),
          (s) => s.hammerPattern !== 'none'
        ),
      ]),
      this.section('Lathing', false, [
        this.select('latheTop', 'Top', LATHE_STYLES),
        this.select('latheCoverage', 'Top coverage', LATHE_COVERAGES, (s) => s.latheTop !== 'none'),
        this.checkbox(
          'latheRawBell',
          'Leave the bell raw',
          (s) => s.latheTop !== 'none' && s.bellShape !== 'none' && s.latheCoverage !== 'edge'
        ),
        this.select('latheBottom', 'Underside', LATHE_STYLES),
      ]),
      this.section('Finish', false, [this.select('finish', 'Finish', FINISHES)]),
      ...this.soundControls(options),
      this.footer(options)
    );

    this.root.append(header, body);
    parent.append(this.root);
    setOpen(window.innerWidth >= COLLAPSE_BELOW);

    // Fires on open and close, on a window resize and when the summary wraps
    this.resizeObserver = new ResizeObserver(this.reportLayout);
    this.resizeObserver.observe(this.root);
    window.addEventListener('resize', this.reportLayout, { passive: true });

    this.unsubscribe = this.store.onChange.add((spec) => this.sync(spec));
    this.sync(this.store.spec);
  }

  dispose(): void {
    this.stopComparison();
    this.listeners.abort();
    this.unsubscribe();
    this.resizeObserver.disconnect();
    window.removeEventListener('resize', this.reportLayout);
    this.onLayout(0, 0);
    this.syncs.length = 0;
    this.root.remove();
  }

  private readonly reportLayout = (): void => {
    const rect = this.root.getBoundingClientRect();
    const width = window.innerWidth;
    if (rect.width >= width - 1) {
      // Sheet along the bottom edge
      this.onLayout(0, -(window.innerHeight - rect.top) / 2);
    } else if (this.root.dataset.open !== 'true') {
      // Closed on a wide screen: only a small card in a corner
      this.onLayout(0, 0);
    } else if (rect.left + rect.width / 2 > width / 2) {
      this.onLayout(-(width - rect.left) / 2, 0);
    } else {
      this.onLayout(rect.right / 2, 0);
    }
  };

  private sync(spec: CymbalSpec): void {
    for (const sync of this.syncs) sync(spec);
    const shape = deriveShape(spec);
    const mm = (metres: number): string => (metres * 1000).toFixed(2);
    this.summary.textContent =
      `${spec.diameter}″ ${CYMBAL_TYPES[spec.type].label} · ${Math.round(shape.mass * 1000)} g · ` +
      `${mm(shape.centerThickness)} mm at the bell, ${mm(shape.edgeThickness)} mm at the edge`;
  }

  private id(): string {
    return `panel-control-${this.nextId++}`;
  }

  private section(title: string, open: boolean, controls: HTMLElement[]): HTMLElement {
    const details = el('details', 'panel__section');
    details.open = open;
    details.append(el('summary', '', title), ...controls);
    return details;
  }

  private field(label: string, control: HTMLElement, value?: HTMLElement): HTMLElement {
    const row = el('div', 'panel__field');
    const caption = el('label', '', label);
    control.id = this.id();
    caption.htmlFor = control.id;
    const head = el('div', 'panel__label');
    head.append(caption);
    if (value) head.append(value);
    row.append(head, control);
    return row;
  }

  private select<K extends KeysOf<string>>(
    key: K,
    label: string,
    options: Labels<CymbalSpec[K] & string>,
    enabled?: (spec: CymbalSpec) => boolean
  ): HTMLElement {
    const select = el('select');
    for (const [value, entry] of Object.entries<string | { label: string }>(options)) {
      const option = el('option', '', labelOf(entry));
      option.value = value;
      select.append(option);
    }
    const mass = key === 'weight' ? new Option('', 'grams') : undefined;
    if (mass) {
      mass.disabled = true;
      select.prepend(mass);
    }
    select.addEventListener('change', () => this.store.update({ [key]: select.value }));
    this.syncs.push((spec) => {
      if (mass) {
        mass.hidden = !spec.grams;
        mass.textContent = `${spec.grams} g · ${WEIGHT_CLASSES[spec.weight].label}`;
      }
      select.value = mass && spec.grams ? mass.value : spec[key];
      if (enabled) select.disabled = !enabled(spec);
    });
    return this.field(label, select);
  }

  /** A short list shown as a row of buttons. */
  private choice<K extends KeysOf<string>, V extends CymbalSpec[K] & string>(
    key: K,
    label: string,
    options: Labels<V>
  ): HTMLElement {
    const group = el('fieldset', 'panel__choice');
    group.append(el('legend', '', label));
    const name = this.id();
    for (const [value, entry] of Object.entries<string | { label: string }>(options)) {
      const option = el('label');
      const input = el('input');
      input.type = 'radio';
      input.name = name;
      input.value = value;
      input.addEventListener('change', () => this.store.update({ [key]: value }));
      this.syncs.push((spec) => {
        input.checked = spec[key] === value;
      });
      option.append(input, el('span', '', labelOf(entry)));
      group.append(option);
    }
    return group;
  }

  private range(
    key: KeysOf<number>,
    label: string,
    enabled?: (spec: CymbalSpec) => boolean
  ): HTMLElement {
    const input = el('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.addEventListener('input', () => this.store.update({ [key]: Number(input.value) }));
    this.syncs.push((spec) => {
      input.value = String(spec[key]);
      if (enabled) input.disabled = !enabled(spec);
    });
    return this.field(label, input);
  }

  /** Diameter in whole inches, within the range the type is made in. */
  private diameter(): HTMLElement {
    const input = el('input');
    input.type = 'range';
    input.step = '1';
    const value = el('output', 'panel__value');
    input.addEventListener('input', () => this.store.update({ diameter: Number(input.value) }));
    this.syncs.push((spec) => {
      const info = CYMBAL_TYPES[spec.type];
      input.min = String(info.minDiameter);
      input.max = String(info.maxDiameter);
      input.value = String(spec.diameter);
      value.textContent = `${spec.diameter}″ · ${(spec.diameter * INCH * 100).toFixed(1)} cm`;
    });
    const field = this.field('Diameter', input, value);
    value.htmlFor = input.id;
    return field;
  }

  private checkbox(
    key: KeysOf<boolean>,
    label: string,
    enabled?: (spec: CymbalSpec) => boolean
  ): HTMLElement {
    const row = el('label', 'panel__check');
    const input = el('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => this.store.update({ [key]: input.checked }));
    this.syncs.push((spec) => {
      input.checked = spec[key];
      if (enabled) input.disabled = !enabled(spec);
    });
    row.append(input, el('span', '', label));
    return row;
  }

  private button(
    label: string,
    onClick: () => void,
    enabled?: (spec: CymbalSpec) => boolean
  ): HTMLButtonElement {
    const button = el('button', 'panel__button', label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    if (enabled)
      this.syncs.push((spec) => {
        button.disabled = !enabled(spec);
      });
    return button;
  }

  private soundControls(options: ConfiguratorPanelOptions): HTMLElement[] {
    let saved: CymbalSpec | undefined;
    let savedEngine: SoundEngine = options.sound;
    const engine = el('select');
    const names = {
      predictive: 'Predictive · beta',
      hybrid: 'Hybrid',
      neural: 'Neural · beta',
      matched: 'Neural · match',
    };
    for (const [key, label] of Object.entries(names)) engine.append(new Option(label, key));
    engine.value = options.sound;
    const mode = () => soundEngine(engine.value);
    const reference = el('a', 'panel__caption');
    reference.style.color = 'inherit';
    const preset = el('select');
    const physical = builds.map((p) => ({
      ...p,
      name: `Zildjian ${p.model}`,
      spec: specFromQuery(p.query),
    }));
    const entries = () => (mode() === 'predictive' ? physical : matchPresets);
    const presetField = this.field('Reference preset', preset);
    const populate = () => {
      presetField.querySelector('label')!.textContent =
        mode() === 'predictive' ? 'Build preset' : 'Reference preset';
      preset.replaceChildren(new Option('Custom', ''));
      preset.options[0]!.disabled = true;
      for (const type of ['crash', 'ride', 'splash', 'china'] as const) {
        const group = el('optgroup');
        group.label = CYMBAL_TYPES[type].label;
        const list = entries().filter((p) => p.spec.type === type);
        list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
        for (const entry of list) group.append(new Option(entry.name, entry.id));
        if (list.length) preset.append(group);
      }
    };
    populate();
    const grams = el('input');
    grams.type = 'range';
    grams.step = '1';
    const value = el('output', 'panel__value');
    const massField = this.field('Mass', grams, value);
    value.htmlFor = grams.id;
    grams.addEventListener('input', () => this.store.update({ grams: Number(grams.value) }), {
      signal: this.listeners.signal,
    });
    preset.addEventListener(
      'change',
      () => {
        const entry = entries().find((p) => p.id === preset.value);
        if (entry) this.store.update(entry.spec);
      },
      { signal: this.listeners.signal }
    );
    engine.addEventListener(
      'change',
      () => {
        populate();
        options.onSound(mode());
        refresh(this.store.spec);
      },
      { signal: this.listeners.signal }
    );
    let timer: number | undefined;
    const info = el('p', 'panel__caption');
    const status = el('p', 'panel__caption');
    status.setAttribute('role', 'status');
    const zone = el('select');
    for (const [id, label] of [
      ['edge', 'Edge · 97%'],
      ['bow', 'Bow · 54%'],
      ['bell', 'Bell area · 12%'],
    ] as const) {
      const option = el('option', '', label);
      option.value = id;
      zone.append(option);
    }
    const match = el('input');
    match.type = 'checkbox';
    match.checked = true;
    const volume = el('label', 'panel__check');
    volume.append(match, el('span', '', 'Match loudness'));
    const save = this.button('Save A', () => {
      this.stopComparison();
      saved = { ...this.store.spec };
      savedEngine = mode();
      refresh(this.store.spec);
    });
    const play = (side: 'A' | 'B') => {
      if (!saved || this.muted) return;
      options.onCompare(saved, savedEngine, side, zone.value as StrikeZone, match.checked);
      status.textContent = `${side} · ${side === 'A' ? 'Saved' : 'Current'}${timer !== undefined ? ' · Alternating every 3 s' : ''}`;
      a.dataset.active = String(side === 'A');
      b.dataset.active = String(side === 'B');
    };
    const a = this.button('Play A', () => {
      this.stopComparison();
      play('A');
    });
    const b = this.button('Play B', () => {
      this.stopComparison();
      play('B');
    });
    const loop = this.button('Loop A/B', () => {
      if (timer !== undefined) return this.stopComparison();
      let next: 'A' | 'B' = 'B';
      timer = window.setInterval(() => {
        play(next);
        next = next === 'B' ? 'A' : 'B';
      }, 3000);
      loop.textContent = 'Stop';
      loop.setAttribute('aria-pressed', 'true');
      play('A');
    });
    this.stopComparison = () => {
      window.clearInterval(timer);
      timer = undefined;
      loop.textContent = 'Loop A/B';
      loop.setAttribute('aria-pressed', 'false');
      a.dataset.active = b.dataset.active = 'false';
      status.textContent = '';
      options.onStopComparison();
    };
    const refresh = (spec: CymbalSpec) => {
      this.stopComparison();
      const predictive = mode() === 'predictive';
      reference.hidden = mode() !== 'matched' && !predictive;
      presetField.hidden = reference.hidden;
      massField.hidden = !predictive;
      if (predictive) {
        const limits = massLimits(spec.diameter);
        grams.min = String(limits.min);
        grams.max = String(limits.max);
        grams.value = String(Math.round(deriveShape(spec).mass * 1000));
        value.textContent = `${grams.value} g`;
        const entry = physical.find((p) => specsEqual(p.spec, spec));
        preset.value = entry?.id ?? '';
        reference.removeAttribute('href');
        const zones = spec.type === 'ride' ? 'Bell, bow & edge' : 'Edge only';
        reference.textContent = canPredict(spec)
          ? `${zones} · Estimated build` +
            (entry
              ? ` · Mass from ${entry.specimens} listing${entry.specimens === 1 ? '' : 's'}${entry.side ? ' · Photo profile' : ''}`
              : '')
          : 'Outside training range · using Neural';
      } else if (!reference.hidden) {
        const target = acousticMatch(spec);
        preset.value = target?.mix === 1 ? target.eq.id : '';
        reference.removeAttribute('href');
        if (target) {
          const { eq, mix } = target;
          const zones = eq.bow ? 'Bell, bow & edge' : 'Edge';
          const label = eq.model ? `Zildjian ${eq.model}` : `Paiste ${eq.id}`;
          reference.textContent = `${zones} EQ: ${label} · ${Math.round(mix * 100)}% mix`;
          if (eq.model) {
            reference.textContent += ' · Estimated build';
          } else {
            reference.href = `/audio/paiste/?model=${eq.id}`;
            reference.textContent += ' · Listen';
          }
        } else {
          reference.textContent = 'No close match · using Neural';
        }
      }
      a.disabled = b.disabled = loop.disabled = !saved || this.muted;
      if (!saved) {
        info.textContent =
          'Save A, then change the sound engine or edit the cymbal to hear B at the same point and strength.';
        return;
      }
      const changed = (Object.keys(saved) as (keyof CymbalSpec)[]).filter(
        (key) => spec[key] !== saved?.[key]
      );
      const count = changed.length + Number(savedEngine !== mode());
      info.textContent = `A: ${names[savedEngine]} · ${saved.diameter}″ ${CYMBAL_TYPES[saved.type].label} · ${ALLOYS[saved.alloy].label} · ${saved.grams ? `${saved.grams} g` : WEIGHT_CLASSES[saved.weight].label}`;
      save.textContent = 'Replace A';
      status.textContent = this.muted
        ? 'Turn sound on to compare.'
        : count
          ? `B: ${names[mode()]} · ${count} ${count === 1 ? 'change' : 'changes'}`
          : 'A and B are identical. Edit the cymbal for B.';
    };
    this.syncs.push(refresh);
    const actions = el('div', 'panel__row');
    actions.append(a, b, loop);
    const section = this.section('Compare sounds · A/B', false, [
      info,
      save,
      this.field('Impact radius', zone),
      volume,
      actions,
      status,
    ]);
    section.classList.add('panel__compare');
    const { signal } = this.listeners;
    section.addEventListener(
      'toggle',
      () => {
        if (!(section as HTMLDetailsElement).open) this.stopComparison();
      },
      { signal }
    );
    for (const control of [zone, match])
      control.addEventListener('change', this.stopComparison, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.stopComparison();
      },
      { signal }
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (event.target instanceof HTMLCanvasElement) this.stopComparison();
      },
      { signal }
    );
    const field = this.field('Sound engine', engine);
    field.append(reference);
    return [field, presetField, massField, section];
  }

  private footer(options: ConfiguratorPanelOptions): HTMLElement {
    const footer = el('footer', 'panel__footer');
    const velocity = el('input');
    velocity.type = 'range';
    velocity.min = '10';
    velocity.max = '100';
    const value = el('output', 'panel__value');
    velocity.value = String(Math.round(options.strikeVelocity * 100));
    value.textContent = `${velocity.value}%`;
    velocity.addEventListener('input', () => {
      this.stopComparison();
      value.textContent = `${velocity.value}%`;
      options.onVelocity(velocity.valueAsNumber / 100);
    });
    footer.append(this.field('Strike strength', velocity, value));

    const views = el('div', 'panel__row');
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Camera view');
    for (const name of options.views) {
      views.append(this.button(name[0]!.toUpperCase() + name.slice(1), () => options.onView(name)));
    }

    const actions = el('div', 'panel__row');
    const sound = this.button('Sound on', () => {
      const muted = options.onToggleMute();
      this.muted = muted;
      this.sync(this.store.spec);
      sound.textContent = muted ? 'Sound off' : 'Sound on';
      sound.setAttribute('aria-pressed', String(!muted));
    });
    sound.setAttribute('aria-pressed', 'true');
    const copy = this.button('Copy link', () => {
      void navigator.clipboard?.writeText(window.location.href).then(
        () => {
          copy.textContent = 'Link copied';
        },
        () => {
          copy.textContent = 'Copy failed';
        }
      );
    });
    copy.addEventListener('blur', () => {
      copy.textContent = 'Copy link';
    });
    const reset = this.button('Reset', () => {
      velocity.value = String(Math.round(options.defaultVelocity * 100));
      velocity.dispatchEvent(new Event('input'));
      this.store.update(createSpec(this.store.spec.type));
    });
    actions.append(sound, copy, reset);

    const credits = el('a', 'panel__caption', 'Audio credits');
    credits.style.color = 'inherit';
    credits.href = '/audio/credits.txt';
    credits.target = '_blank';
    credits.rel = 'noopener';
    footer.append(el('h2', 'panel__caption', 'View'), views, actions, credits);
    return footer;
  }
}
