import type { AcousticModel } from '@configurator/acoustics';
import { renderStrike, type Strike } from './synth';

export interface RenderRequest {
  id: number;
  model: AcousticModel;
  strike: Strike;
  sampleRate: number;
}

export interface RenderResponse {
  id: number;
  pcm: Float32Array;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RenderRequest>) => void) | null;
  postMessage(message: RenderResponse, transfer: Transferable[]): void;
};

scope.onmessage = (event) => {
  const { id, model, strike, sampleRate } = event.data;
  const pcm = renderStrike(model, strike, sampleRate);
  scope.postMessage({ id, pcm }, [pcm.buffer]);
};
