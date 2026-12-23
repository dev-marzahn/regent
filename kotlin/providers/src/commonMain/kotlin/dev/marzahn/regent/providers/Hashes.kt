package dev.marzahn.regent.providers

private const val PRIME_1 = 0x9e3779b185ebca87uL
private const val PRIME_2 = 0xc2b2ae3d27d4eb4fuL
private const val PRIME_3 = 0x165667b19e3779f9uL
private const val PRIME_4 = 0x85ebca77c2b2ae63uL
private const val PRIME_5 = 0x27d4eb2f165667c5uL
private const val STRIPE_BYTES = 32

internal expect fun sha256Hex(text: String): String

internal fun xxHash64(bytes: ByteArray, seed: ULong): ULong {
  var offset = 0
  var hash = seed + PRIME_5

  if (bytes.size >= STRIPE_BYTES) {
    val lane1 = LaneOfIntHalves(seed + PRIME_1 + PRIME_2)
    val lane2 = LaneOfIntHalves(seed + PRIME_2)
    val lane3 = LaneOfIntHalves(seed)
    val lane4 = LaneOfIntHalves(seed - PRIME_1)
    while (offset + STRIPE_BYTES <= bytes.size) {
      lane1.absorb(bytes, offset)
      lane2.absorb(bytes, offset + 8)
      lane3.absorb(bytes, offset + 16)
      lane4.absorb(bytes, offset + 24)
      offset += STRIPE_BYTES
    }
    hash =
      lane1.value.rotateLeft(1) + lane2.value.rotateLeft(7) + lane3.value.rotateLeft(12) + lane4.value.rotateLeft(18)
    for (lane in listOf(lane1, lane2, lane3, lane4)) hash = (hash xor scrambled(lane.value)) * PRIME_1 + PRIME_4
  }

  hash += bytes.size.toULong()
  while (offset + 8 <= bytes.size) {
    val word = ulongOf(high = bytes.intAt(offset + 4), low = bytes.intAt(offset))
    hash = (hash xor scrambled(word)).rotateLeft(27) * PRIME_1 + PRIME_4
    offset += 8
  }
  if (offset + 4 <= bytes.size) {
    hash = (hash xor bytes.intAt(offset).toUInt().toULong() * PRIME_1).rotateLeft(23) * PRIME_2 + PRIME_3
    offset += 4
  }
  while (offset < bytes.size) {
    hash = (hash xor bytes[offset].toUByte().toULong() * PRIME_5).rotateLeft(11) * PRIME_1
    offset += 1
  }

  hash = (hash xor (hash shr 33)) * PRIME_2
  hash = (hash xor (hash shr 29)) * PRIME_3
  return hash xor (hash shr 32)
}

private class LaneOfIntHalves(start: ULong) {
  private var high = start.highHalf()
  private var low = start.toInt()

  val value: ULong
    get() = ulongOf(high, low)

  fun absorb(bytes: ByteArray, offset: Int) {
    val inputLow = bytes.intAt(offset)
    val addedLow = inputLow * PRIME_2_LOW
    val addedHigh = highHalfOfProduct(bytes.intAt(offset + 4), inputLow, PRIME_2_HIGH, PRIME_2_LOW)
    val sumLow = low + addedLow
    val carry = if (sumLow.toUInt() < addedLow.toUInt()) 1 else 0
    val sumHigh = high + addedHigh + carry

    val rotatedHigh = (sumLow ushr 1) or (sumHigh shl 31)
    val rotatedLow = (sumHigh ushr 1) or (sumLow shl 31)
    high = highHalfOfProduct(rotatedHigh, rotatedLow, PRIME_1_HIGH, PRIME_1_LOW)
    low = rotatedLow * PRIME_1_LOW
  }

  private companion object {
    val PRIME_1_HIGH = PRIME_1.highHalf()
    val PRIME_1_LOW = PRIME_1.toInt()
    val PRIME_2_HIGH = PRIME_2.highHalf()
    val PRIME_2_LOW = PRIME_2.toInt()
  }
}

private fun scrambled(word: ULong): ULong = (word * PRIME_2).rotateLeft(31) * PRIME_1

private fun ulongOf(high: Int, low: Int): ULong = (high.toUInt().toULong() shl 32) or low.toUInt().toULong()

private fun ULong.highHalf(): Int = (this shr 32).toInt()

private fun highHalfOfProduct(high: Int, low: Int, factorHigh: Int, factorLow: Int): Int =
  carryOfLowHalves(low, factorLow) + low * factorHigh + high * factorLow

private fun carryOfLowHalves(first: Int, second: Int): Int {
  val firstLow = first and 0xffff
  val firstHigh = first ushr 16
  val secondLow = second and 0xffff
  val secondHigh = second ushr 16
  val middle = firstHigh * secondLow + (firstLow * secondLow ushr 16)
  val otherMiddle = firstLow * secondHigh + (middle and 0xffff)
  return firstHigh * secondHigh + (middle ushr 16) + (otherMiddle ushr 16)
}

private fun ByteArray.intAt(offset: Int): Int =
  (this[offset].toInt() and 0xff) or
    (this[offset + 1].toInt() and 0xff shl 8) or
    (this[offset + 2].toInt() and 0xff shl 16) or
    (this[offset + 3].toInt() shl 24)
