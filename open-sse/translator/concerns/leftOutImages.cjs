const IMAGE_LEFT_OUT = "\n[Image left out: it can't be passed on in this streamed reply.]\n";

function leftOutImagesText(images) {
  return Array.isArray(images) ? IMAGE_LEFT_OUT.repeat(images.length) : "";
}

module.exports = { IMAGE_LEFT_OUT, leftOutImagesText };
