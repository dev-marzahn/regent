const IMAGE_LEFT_OUT =
  "\n[Image left out: this client can't receive images in a streamed reply.]\n";

export function leftOutImagesText(images) {
  return Array.isArray(images) ? IMAGE_LEFT_OUT.repeat(images.length) : "";
}
