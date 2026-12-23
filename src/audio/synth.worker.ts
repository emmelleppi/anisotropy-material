import { type RenderRequest, renderRequest } from './comparison';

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
  const pcm = renderRequest(event.data, bank);
  scope.postMessage({ pcm }, [pcm.buffer]);
};
