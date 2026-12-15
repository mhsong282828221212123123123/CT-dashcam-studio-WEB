// Assets may finish loading after a paused frame has been drawn.
const listeners = new Set<() => void>();
export const onPreviewAsset = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const previewAssetReady = () => {
  for (const listener of listeners) listener();
};
