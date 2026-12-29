/** What the API keeps is at most 1 MiB. Aiming lower keeps a phone's upload short. */
const TARGET_BYTES = 450_000;
const LONGEST_SIDE = 1600;

export class PhotoError extends Error {}

/** The size a picture is drawn at: never larger than it was, and the same shape. */
export function fitWithin(width: number, height: number, longest: number) {
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Makes a chosen picture small enough to keep, and returns it as base64.
 *
 * It is drawn again rather than copied, so what a camera writes beside a
 * picture, such as where it was taken, never leaves the device.
 */
export async function shrinkPhoto(file: Blob): Promise<string> {
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoError("This device can't open that picture. Choose a JPEG or PNG instead.");
  }
  try {
    let smallest: Blob | null = null;
    for (const [side, quality] of [[LONGEST_SIDE, 0.82], [LONGEST_SIDE, 0.65], [1200, 0.65], [900, 0.6]]) {
      smallest = await draw(picture, side, quality);
      if (smallest.size <= TARGET_BYTES) break;
    }
    return await asBase64(smallest!);
  } finally {
    picture.close();
  }
}

async function draw(picture: ImageBitmap, side: number, quality: number): Promise<Blob> {
  const { width, height } = fitWithin(picture.width, picture.height, side);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new PhotoError("This device couldn't prepare that picture. Try a smaller one.");
  // A JPEG has no see-through parts; left alone they would turn black.
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  context.drawImage(picture, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new PhotoError("This device couldn't prepare that picture. Try a smaller one.");
  return blob;
}

function asBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new PhotoError("That picture couldn't be read. Choose it again."));
    reader.readAsDataURL(blob);
  });
}
