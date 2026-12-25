interface Capture {
  stop(): void;
}

// Acquire sequentially so a denied microphone never opens the camera.
export async function acquireMedia<A extends Capture, V extends Capture>(
  microphone: () => Promise<A>,
  camera: (() => Promise<V>) | null,
  active: () => boolean,
  onMicrophone: (audio: A) => void,
) {
  const audio = await microphone();
  if (!active()) {
    audio.stop();
    return null;
  }
  onMicrophone(audio);
  const video = camera ? await camera().catch(() => null) : null;
  if (!active()) {
    video?.stop();
    audio.stop();
    return null;
  }
  return { audio, video };
}
