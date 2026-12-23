import type { AcousticModel } from '@configurator/acoustics';
import { renderStrike, SAMPLE_RATE, type Strike } from './synth';

export interface RenderRequest {
  model: AcousticModel;
  strike: Strike;
}

export interface RenderResponse {
  pcm: Float32Array;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RenderRequest | Float32Array>) => void) | null;
  postMessage(message: RenderResponse, transfer: Transferable[]): void;
};

let bank: Float32Array | undefined;
scope.onmessage = (event) => {
  if (event.data instanceof Float32Array) {
    bank = event.data;
    return;
  }
  const { model, strike } = event.data;
  const pcm = renderStrike(model, strike, SAMPLE_RATE, bank);
  scope.postMessage({ pcm }, [pcm.buffer]);
};
