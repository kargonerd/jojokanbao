package expo.modules.jojopdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files

class JojoPdfSystemFontInstallerTest {

  private fun buildMinimalNameTable(familyName: String, postScriptName: String): ByteArray {
    val famBytes = familyName.toByteArray(StandardCharsets.UTF_16BE)
    val psBytes = postScriptName.toByteArray(StandardCharsets.UTF_16BE)
    val out = ByteArrayOutputStream()
    DataOutputStream(out).use { dos ->
      dos.writeShort(0) // format
      dos.writeShort(2) // count
      dos.writeShort(6 + 2 * 12) // stringOffset

      // Record 0: Family name (nameID = 1, platformID = 3 Windows)
      dos.writeShort(3)
      dos.writeShort(1)
      dos.writeShort(0x0409)
      dos.writeShort(1)
      dos.writeShort(famBytes.size)
      dos.writeShort(0)

      // Record 1: PostScript name (nameID = 6, platformID = 3 Windows)
      dos.writeShort(3)
      dos.writeShort(1)
      dos.writeShort(0x0409)
      dos.writeShort(6)
      dos.writeShort(psBytes.size)
      dos.writeShort(famBytes.size)

      dos.write(famBytes)
      dos.write(psBytes)
    }
    return out.toByteArray()
  }

  private fun buildMinimalOs2Table(weight: Int, codePageRange1: Int): ByteArray {
    val bytes = ByteArray(86)
    bytes[4] = ((weight ushr 8) and 0xff).toByte()
    bytes[5] = (weight and 0xff).toByte()
    bytes[78] = ((codePageRange1 ushr 24) and 0xff).toByte()
    bytes[79] = ((codePageRange1 ushr 16) and 0xff).toByte()
    bytes[80] = ((codePageRange1 ushr 8) and 0xff).toByte()
    bytes[81] = (codePageRange1 and 0xff).toByte()
    return bytes
  }

  private fun buildSyntheticTtc(
    faces: List<Triple<String, String, Int>>,
    minSizeBytes: Int = 1200,
  ): ByteArray {
    // Build a valid 'ttcf' collection with `faces.size` Offset Tables + 'name' & 'OS/2' tables.
    val numFaces = faces.size
    val ttcfHeaderSize = 12 + numFaces * 4
    val faceDirSize = 12 + 2 * 16
    var dataCursor = ttcfHeaderSize + numFaces * faceDirSize

    val nameTables = ArrayList<ByteArray>(numFaces)
    val os2Tables = ArrayList<ByteArray>(numFaces)
    val nameOffsets = IntArray(numFaces)
    val os2Offsets = IntArray(numFaces)

    for (i in 0 until numFaces) {
      val (fam, ps, weight) = faces[i]
      val cpBit = when {
        "SC" in fam -> 1 shl 18
        "TC" in fam -> 1 shl 20
        "JP" in fam -> 1 shl 17
        else -> 1 shl 19
      }
      val nameTbl = buildMinimalNameTable(fam, ps)
      val os2Tbl = buildMinimalOs2Table(weight, cpBit)
      nameOffsets[i] = dataCursor
      dataCursor += nameTbl.size
      os2Offsets[i] = dataCursor
      dataCursor += os2Tbl.size
      nameTables.add(nameTbl)
      os2Tables.add(os2Tbl)
    }

    // Pad to minSizeBytes so file-length sanity/bonus filters behave as expected.
    val padBytes = ByteArray((minSizeBytes - dataCursor).coerceAtLeast(0))

    val out = ByteArrayOutputStream()
    DataOutputStream(out).use { dos ->
      dos.writeInt(0x74746366) // 'ttcf'
      dos.writeInt(0x00010000) // version 1.0
      dos.writeInt(numFaces)
      for (i in 0 until numFaces) {
        dos.writeInt(ttcfHeaderSize + i * faceDirSize)
      }
      for (i in 0 until numFaces) {
        dos.writeInt(0x4f54544f) // 'OTTO'
        dos.writeShort(2) // numTables
        dos.writeShort(32)
        dos.writeShort(1)
        dos.writeShort(0)

        // 'OS/2'
        dos.writeInt(0x4f532f32)
        dos.writeInt(0)
        dos.writeInt(os2Offsets[i])
        dos.writeInt(os2Tables[i].size)

        // 'name'
        dos.writeInt(0x6e616d65)
        dos.writeInt(0)
        dos.writeInt(nameOffsets[i])
        dos.writeInt(nameTables[i].size)
      }
      for (i in 0 until numFaces) {
        dos.write(nameTables[i])
        dos.write(os2Tables[i])
      }
      dos.write(padBytes)
    }
    return out.toByteArray()
  }

  @Test
  fun `inspectSfntFileFaces extracts JP KR SC TC sub-faces from Android CJK TTC collection`() {
    val dir = Files.createTempDirectory("jojo-cjk-ttc").toFile()
    try {
      val serifTtc = File(dir, "NotoSerifCJK-Regular.ttc")
      serifTtc.writeBytes(
        buildSyntheticTtc(
          listOf(
            Triple("Noto Serif CJK JP", "NotoSerifCJKjp-Regular", 400),
            Triple("Noto Serif CJK KR", "NotoSerifCJKkr-Regular", 400),
            Triple("Noto Serif CJK SC", "NotoSerifCJKsc-Regular", 400),
            Triple("Noto Serif CJK TC", "NotoSerifCJKtc-Regular", 400),
          ),
        ),
      )

      val sansTtc = File(dir, "NotoSansCJK-Regular.ttc")
      sansTtc.writeBytes(
        buildSyntheticTtc(
          listOf(
            Triple("Noto Sans CJK JP", "NotoSansCJKjp-Regular", 400),
            Triple("Noto Sans CJK KR", "NotoSansCJKkr-Regular", 400),
            Triple("Noto Sans CJK SC", "NotoSansCJKsc-Regular", 400),
            Triple("Noto Sans CJK TC", "NotoSansCJKtc-Regular", 400),
            Triple("Noto Sans CJK SC Bold", "NotoSansCJKsc-Bold", 700),
          ),
        ),
      )

      val serifFaces = JojoPdfSystemFontInstaller.inspectSfntFileFaces(serifTtc)
      assertEquals(4, serifFaces.size)
      val scSerif = serifFaces.firstOrNull { it.region == "SC" }
      assertNotNull(scSerif)
      assertEquals(2, scSerif!!.ttcIndex)
      assertTrue(scSerif.isSerif)

      val roles = JojoPdfSystemFontInstaller.selectSystemCjkRoles(listOf(dir))
      val chosenScSerif = roles[JojoPdfSystemFontInstaller.ROLE_SC_SERIF]?.first
      val chosenScSans = roles[JojoPdfSystemFontInstaller.ROLE_SC_SANS]?.first
      val chosenScBold = roles[JojoPdfSystemFontInstaller.ROLE_SC_SANS_BOLD]?.first

      assertNotNull(chosenScSerif)
      assertEquals(serifTtc.absolutePath, chosenScSerif!!.path)
      assertEquals(2, chosenScSerif.ttcIndex)

      assertNotNull(chosenScSans)
      assertEquals(sansTtc.absolutePath, chosenScSans!!.path)
      assertEquals(2, chosenScSans.ttcIndex)

      assertNotNull(chosenScBold)
      assertEquals(sansTtc.absolutePath, chosenScBold!!.path)
      assertEquals(4, chosenScBold.ttcIndex)
    } finally {
      dir.deleteRecursively()
    }
  }

  @Test
  fun `large OEM font without CJK filename is discovered and beats small subset font`() {
    val dir = Files.createTempDirectory("jojo-cjk-oem").toFile()
    try {
      val smallSubset = File(dir, "NotoSansSC-Mini.ttf")
      smallSubset.writeBytes(
        buildSyntheticTtc(
          listOf(Triple("Noto Sans SC Mini", "NotoSansSC-Mini", 400)),
          minSizeBytes = 64 * 1024,
        ),
      )

      val fullOemTtc = File(dir, "CustomVendorFont.ttc")
      fullOemTtc.writeBytes(
        buildSyntheticTtc(
          listOf(
            Triple("Vendor Sans JP", "VendorSansJP-Regular", 400),
            Triple("Vendor Sans SC", "VendorSansSC-Regular", 400),
          ),
          minSizeBytes = 2 * 1024 * 1024 + 1024,
        ),
      )

      val kaithiFont = File(dir, "NotoSansKaithi-Regular.ttf")
      kaithiFont.writeBytes(
        buildSyntheticTtc(
          listOf(Triple("Noto Sans Kaithi SC", "NotoSansKaithi-Regular", 400)),
          minSizeBytes = 32 * 1024,
        ),
      )
      val kaithiFaces = JojoPdfSystemFontInstaller.inspectSfntFileFaces(kaithiFont)
      assertEquals(1, kaithiFaces.size)
      assertFalse(kaithiFaces[0].isSerif)

      val roles = JojoPdfSystemFontInstaller.selectSystemCjkRoles(listOf(dir))
      val chosenScSans = roles[JojoPdfSystemFontInstaller.ROLE_SC_SANS]?.first
      assertNotNull(chosenScSans)
      assertEquals(fullOemTtc.absolutePath, chosenScSans!!.path)
      assertEquals(1, chosenScSans.ttcIndex)
    } finally {
      dir.deleteRecursively()
    }
  }
}
