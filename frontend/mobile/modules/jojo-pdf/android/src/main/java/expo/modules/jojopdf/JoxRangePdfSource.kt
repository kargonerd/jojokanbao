package expo.modules.jojopdf

import io.legere.pdfiumandroid.PdfiumSource
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Properties
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil
import kotlin.math.min

private class ByteArrayLruCache(private val maxBytes: Int) {
  private val entries = LinkedHashMap<String, ByteArray>(32, 0.75f, true)
  private var currentBytes = 0

  @Synchronized
  fun get(key: String): ByteArray? = entries[key]

  @Synchronized
  fun put(key: String, value: ByteArray) {
    val size = value.size.coerceAtLeast(1)
    if (size > maxBytes) return
    entries.put(key, value)?.let { previous ->
      currentBytes -= previous.size.coerceAtLeast(1)
    }
    currentBytes += size
    val iterator = entries.entries.iterator()
    while (currentBytes > maxBytes && iterator.hasNext()) {
      val eldest = iterator.next()
      currentBytes -= eldest.value.size.coerceAtLeast(1)
      iterator.remove()
    }
  }
}

interface RangeHttpTransport {
  data class RangeResponse(
    val statusCode: Int,
    val contentRange: String?,
    val contentLength: Long?,
    val bytes: ByteArray,
  )

  @Throws(IOException::class)
  fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeResponse

  @Throws(IOException::class)
  fun fetchHeadLength(url: String): Long?

  @Throws(IOException::class)
  fun fetchFull(url: String): RangeResponse
}

class DefaultUrlConnectionTransport(
  private val connectTimeoutMs: Int = 15_000,
  private val readTimeoutMs: Int = 25_000,
) : RangeHttpTransport {

  private fun openConnection(url: String, method: String): HttpURLConnection {
    val conn = (URL(url).openConnection() as HttpURLConnection)
    conn.instanceFollowRedirects = true
    conn.requestMethod = method
    conn.connectTimeout = connectTimeoutMs
    conn.readTimeout = readTimeoutMs
    conn.setRequestProperty("Accept", "application/pdf, application/octet-stream, */*")
    conn.setRequestProperty("User-Agent", "JOJOKanbaoMobile/1.0")
    return conn
  }

  private fun readStreamBytes(conn: HttpURLConnection, code: Int): ByteArray {
    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
    if (stream == null) return ByteArray(0)
    return stream.use { input ->
      val out = ByteArrayOutputStream()
      val buf = ByteArray(16 * 1024)
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        if (n > 0) out.write(buf, 0, n)
      }
      if (code in 200..299) out.toByteArray() else ByteArray(0)
    }
  }

  override fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeHttpTransport.RangeResponse {
    val conn = openConnection(url, "GET")
    conn.setRequestProperty("Range", "bytes=$begin-${endExclusive - 1}")
    return try {
      val code = conn.responseCode
      val contentRange = conn.getHeaderField("Content-Range")
      val contentLength = conn.contentLengthLong.takeIf { it >= 0 }
      val bytes = readStreamBytes(conn, code)
      RangeHttpTransport.RangeResponse(code, contentRange, contentLength, bytes)
    } finally {
      conn.disconnect()
    }
  }

  override fun fetchHeadLength(url: String): Long? {
    val conn = openConnection(url, "HEAD")
    return try {
      val code = conn.responseCode
      if (code !in 200..299) null else conn.contentLengthLong.takeIf { it > 0 }
    } finally {
      conn.disconnect()
    }
  }

  override fun fetchFull(url: String): RangeHttpTransport.RangeResponse {
    val conn = openConnection(url, "GET")
    return try {
      val code = conn.responseCode
      val contentLength = conn.contentLengthLong.takeIf { it >= 0 }
      val bytes = readStreamBytes(conn, code)
      RangeHttpTransport.RangeResponse(code, null, contentLength, bytes)
    } finally {
      conn.disconnect()
    }
  }
}

data class PdfStreamMetadata(
  val docHash: String,
  val totalLength: Long,
  val mode: PdfProtectionMode,
  val buffered: Boolean,
)

class JoxPdfBlockCache(
  private val rootDir: File,
  private val transport: RangeHttpTransport = DefaultUrlConnectionTransport(),
  val blockSize: Int = DEFAULT_BLOCK_SIZE,
  private val maxDiskBytes: Long = DEFAULT_MAX_DISK_BYTES,
  private val retryBackoffMs: LongArray = longArrayOf(120L, 360L),
) {
  companion object {
    const val DEFAULT_BLOCK_SIZE = 256 * 1024
    const val DEFAULT_MAX_DISK_BYTES = 192L * 1024L * 1024L
    private const val EXPORT_CONCURRENCY = 6
    private val RETRYABLE_HTTP_CODES = setOf(408, 425, 429, 500, 502, 503, 504)
    private val CONTENT_RANGE_REGEX = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE)

    @Volatile
    private var sharedInstance: JoxPdfBlockCache? = null

    fun shared(cacheDir: File): JoxPdfBlockCache {
      return sharedInstance ?: synchronized(this) {
        sharedInstance ?: JoxPdfBlockCache(File(cacheDir, "jojo-pdf-blocks")).also {
          sharedInstance = it
        }
      }
    }
  }

  private val memoryCache = ByteArrayLruCache(16 * 1024 * 1024)

  private val locks = ConcurrentHashMap<String, Any>()
  private val writesSincePrune = AtomicInteger(0)
  private val tempCounter = AtomicLong(0)

  init {
    rootDir.mkdirs()
  }

  private fun lockFor(key: String): Any = locks.computeIfAbsent(key) { Any() }

  fun docHash(url: String, joxObjectKey: String?): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val bytes = digest.digest("$url|${joxObjectKey.orEmpty()}".toByteArray(Charsets.UTF_8))
    return bytes.joinToString("") { "%02x".format(it) }
  }

  private fun metaFile(hash: String) = File(rootDir, "$hash.meta.props")
  private fun blockFile(hash: String, blockIndex: Int) = File(rootDir, "$hash.$blockIndex.bin")
  private fun fullFile(hash: String) = File(rootDir, "$hash.full.pdf")

  private fun serializeMetadata(totalLength: Long, mode: PdfProtectionMode, buffered: Boolean): ByteArray {
    val props = Properties().apply {
      setProperty("totalLength", totalLength.toString())
      setProperty("mode", mode.name)
      setProperty("buffered", buffered.toString())
    }
    val out = ByteArrayOutputStream()
    props.store(out, null)
    return out.toByteArray()
  }

  private fun writeAtomic(target: File, bytes: ByteArray) {
    rootDir.mkdirs()
    val tmp = File(rootDir, "${target.name}.${tempCounter.incrementAndGet()}.${System.nanoTime()}.tmp")
    tmp.writeBytes(bytes)
    if (!tmp.renameTo(target)) {
      target.writeBytes(bytes)
      tmp.delete()
    }
    if (writesSincePrune.incrementAndGet() >= 32) {
      writesSincePrune.set(0)
      pruneDiskCache()
    }
  }

  fun pruneDiskCache() {
    val files = rootDir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") }
      ?.sortedByDescending { it.lastModified() } ?: return
    var total = 0L
    for (file in files) {
      total += file.length()
      if (total > maxDiskBytes) {
        file.delete()
      }
    }
  }

  private data class ParsedContentRange(val begin: Long, val end: Long, val total: Long?)

  private fun parseContentRange(header: String?): ParsedContentRange? {
    val trimmed = header?.trim() ?: return null
    val match = CONTENT_RANGE_REGEX.matchEntire(trimmed) ?: return null
    val begin = match.groupValues[1].toLongOrNull() ?: return null
    val end = match.groupValues[2].toLongOrNull() ?: return null
    val total = if (match.groupValues[3] == "*") null else match.groupValues[3].toLongOrNull()
    if (begin < 0 || end < begin) return null
    if (total != null && total <= end) return null
    return ParsedContentRange(begin, end, total)
  }

  private fun fetchValidatedRangeOnce(url: String, begin: Long, endExclusive: Long): Pair<ByteArray, Long?> {
    val response = transport.fetchRange(url, begin, endExclusive)
    if (response.statusCode != 206) {
      if (response.statusCode == 200) {
        throw IllegalStateException("PDF server ignored the Range header; refusing to download the complete file")
      }
      if (response.statusCode in RETRYABLE_HTTP_CODES) {
        throw IOException("PDF range request failed transiently with HTTP ${response.statusCode}")
      }
      throw IllegalStateException("PDF range request failed with HTTP ${response.statusCode}")
    }
    val parsed = parseContentRange(response.contentRange)
      ?: throw IllegalStateException("PDF range response has an invalid Content-Range header")
    val expectedEnd = parsed.total?.let { min(endExclusive, it) - 1L }
    if (
      parsed.begin != begin ||
      parsed.end >= endExclusive ||
      (expectedEnd != null && parsed.end != expectedEnd)
    ) {
      throw IllegalStateException("PDF range response has an invalid Content-Range header")
    }
    if (response.bytes.size.toLong() != parsed.end - parsed.begin + 1L) {
      throw IOException("PDF range response length (${response.bytes.size}) does not match Content-Range")
    }
    return response.bytes to parsed.total
  }

  private fun fetchValidatedRange(url: String, begin: Long, endExclusive: Long): Pair<ByteArray, Long?> {
    var attempt = 0
    while (true) {
      try {
        return fetchValidatedRangeOnce(url, begin, endExclusive)
      } catch (error: IOException) {
        if (attempt >= retryBackoffMs.size) throw error
        val sleepMs = retryBackoffMs[attempt]
        attempt += 1
        if (sleepMs > 0L) {
          try {
            Thread.sleep(sleepMs)
          } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            throw error
          }
        }
      }
    }
  }

  fun resolveMetadata(url: String, joxObjectKey: String?): PdfStreamMetadata {
    val hash = docHash(url, joxObjectKey)
    val meta = metaFile(hash)
    synchronized(lockFor("meta:$hash")) {
      if (meta.exists()) {
        runCatching {
          val props = Properties().apply { load(ByteArrayInputStream(meta.readBytes())) }
          val totalLength = props.getProperty("totalLength")?.toLongOrNull() ?: 0L
          val mode = PdfProtectionMode.valueOf(props.getProperty("mode").orEmpty())
          val buffered = props.getProperty("buffered")?.toBooleanStrictOrNull() ?: false
          if (totalLength > 0 && (!buffered || fullFile(hash).length() == totalLength)) {
            return PdfStreamMetadata(hash, totalLength, mode, buffered)
          }
        }
      }

      try {
        val (firstRaw, rangeTotal) = fetchValidatedRange(url, 0L, blockSize.toLong())
        val (mode, decodedFirst) = JoxCodec.detectAndDecodeInitialChunk(firstRaw, joxObjectKey)
        val totalLength = rangeTotal ?: transport.fetchHeadLength(url)
          ?: throw IllegalStateException("PDF range loading requires Content-Range or HEAD Content-Length from the CDN")

        memoryCache.put("$hash:0", decodedFirst)
        writeAtomic(blockFile(hash, 0), decodedFirst)
        writeAtomic(meta, serializeMetadata(totalLength, mode, false))
        return PdfStreamMetadata(hash, totalLength, mode, false)
      } catch (rangeError: IOException) {
        val full = transport.fetchFull(url)
        if (full.statusCode !in 200..299) {
          throw IllegalStateException("PDF request failed with HTTP ${full.statusCode}", rangeError)
        }
        val (mode, decodedFull) = JoxCodec.detectAndDecodeInitialChunk(full.bytes, joxObjectKey)
        writeAtomic(fullFile(hash), decodedFull)
        writeAtomic(meta, serializeMetadata(decodedFull.size.toLong(), mode, true))
        return PdfStreamMetadata(hash, decodedFull.size.toLong(), mode, true)
      }
    }
  }

  fun getBlock(url: String, joxObjectKey: String?, metadata: PdfStreamMetadata, blockIndex: Int): ByteArray {
    val blockStart = blockIndex.toLong() * blockSize.toLong()
    val expectedSize = min(blockSize.toLong(), metadata.totalLength - blockStart).toInt()
    if (expectedSize <= 0) return ByteArray(0)

    val memKey = "${metadata.docHash}:$blockIndex"
    memoryCache.get(memKey)?.let { cached ->
      if (cached.size == expectedSize) return cached
    }

    if (metadata.buffered) {
      RandomAccessFile(fullFile(metadata.docHash), "r").use { raf ->
        val out = ByteArray(expectedSize)
        raf.seek(blockStart)
        raf.readFully(out)
        memoryCache.put(memKey, out)
        return out
      }
    }

    val diskFile = blockFile(metadata.docHash, blockIndex)
    synchronized(lockFor("block:$memKey")) {
      memoryCache.get(memKey)?.let { cached ->
        if (cached.size == expectedSize) return cached
      }
      if (diskFile.exists() && diskFile.length() == expectedSize.toLong()) {
        val bytes = diskFile.readBytes()
        diskFile.setLastModified(System.currentTimeMillis())
        memoryCache.put(memKey, bytes)
        return bytes
      }

      val (raw, _) = fetchValidatedRange(url, blockStart, blockStart + expectedSize.toLong())
      val decoded = JoxCodec.decodeInPlace(raw, metadata.mode, joxObjectKey, blockStart)
      writeAtomic(diskFile, decoded)
      memoryCache.put(memKey, decoded)
      return decoded
    }
  }

  fun openSource(url: String, joxObjectKey: String?): JoxRangePdfSource {
    val metadata = resolveMetadata(url, joxObjectKey)
    return JoxRangePdfSource(this, url, joxObjectKey, metadata)
  }

  fun exportFullPdf(
    url: String,
    joxObjectKey: String?,
    destination: File,
    onProgress: ((loadedBytes: Long, totalBytes: Long) -> Unit)? = null,
  ): Long {
    val metadata = resolveMetadata(url, joxObjectKey)
    destination.parentFile?.mkdirs()
    val partFile = File(destination.parentFile ?: rootDir, "${destination.name}.${System.nanoTime()}.part")
    val totalBlocks = ceil(metadata.totalLength.toDouble() / blockSize.toDouble()).toInt().coerceAtLeast(1)
    val nextBlock = AtomicInteger(0)
    val loadedBytes = AtomicLong(0L)
    val workerCount = min(EXPORT_CONCURRENCY, totalBlocks)
    val pool = Executors.newFixedThreadPool(workerCount)

    try {
      RandomAccessFile(partFile, "rw").use { raf ->
        raf.setLength(metadata.totalLength)
        val fileLock = Any()
        val tasks = (0 until workerCount).map {
          Callable<Unit> {
            while (true) {
              val index = nextBlock.getAndIncrement()
              if (index >= totalBlocks) break
              val bytes = getBlock(url, joxObjectKey, metadata, index)
              synchronized(fileLock) {
                raf.seek(index.toLong() * blockSize.toLong())
                raf.write(bytes)
              }
              val current = loadedBytes.addAndGet(bytes.size.toLong()).coerceAtMost(metadata.totalLength)
              onProgress?.invoke(current, metadata.totalLength)
            }
          }
        }
        val futures = pool.invokeAll(tasks)
        for (future in futures) {
          future.get()
        }
        raf.fd.sync()
      }
      if (destination.exists()) destination.delete()
      if (!partFile.renameTo(destination)) {
        partFile.copyTo(destination, overwrite = true)
        partFile.delete()
      }
      return metadata.totalLength
    } catch (error: Throwable) {
      partFile.delete()
      throw error
    } finally {
      pool.shutdownNow()
    }
  }
}

class JoxRangePdfSource(
  private val cache: JoxPdfBlockCache,
  private val url: String,
  private val joxObjectKey: String?,
  val metadata: PdfStreamMetadata,
) : PdfiumSource {
  private val closed = AtomicBoolean(false)
  private val lastReadError = AtomicReference<Throwable?>(null)

  @Volatile
  var taintedByReadFailure: Boolean = false
    private set

  override val length: Long
    get() = metadata.totalLength

  fun consumeReadError(): Throwable? = lastReadError.getAndSet(null)

  private fun failWithZeroFill(
    buffer: ByteArray,
    fromIndex: Int,
    targetBytes: Int,
    cause: Throwable,
  ): Int {
    taintedByReadFailure = true
    lastReadError.compareAndSet(null, cause)
    if (fromIndex < targetBytes) {
      buffer.fill(0, fromIndex, targetBytes)
    }
    return targetBytes
  }

  override fun read(position: Long, buffer: ByteArray, size: Int): Int {
    if (size <= 0 || buffer.isEmpty() || position < 0 || position >= metadata.totalLength) return 0
    val maxReadable = min(min(size, buffer.size).toLong(), metadata.totalLength - position).toInt()
    if (maxReadable <= 0) return 0
    if (closed.get()) {
      return failWithZeroFill(buffer, 0, maxReadable, IOException("PDF 数据源已关闭"))
    }
    var destOffset = 0
    return try {
      var remaining = maxReadable
      var currentPos = position
      val blockSizeLong = cache.blockSize.toLong()

      while (remaining > 0) {
        if (closed.get()) {
          return failWithZeroFill(buffer, destOffset, maxReadable, IOException("PDF 数据源已关闭"))
        }
        val blockIndex = (currentPos / blockSizeLong).toInt()
        val offsetInBlock = (currentPos % blockSizeLong).toInt()
        val block = cache.getBlock(url, joxObjectKey, metadata, blockIndex)
        val available = (block.size - offsetInBlock).coerceAtLeast(0)
        if (available == 0) {
          throw IOException("PDF 分片 $blockIndex 数据不完整")
        }
        val toCopy = min(remaining, available)
        System.arraycopy(block, offsetInBlock, buffer, destOffset, toCopy)
        currentPos += toCopy
        destOffset += toCopy
        remaining -= toCopy
      }
      destOffset
    } catch (error: Throwable) {
      // Never return 0/-1 for an in-bounds read: PDFium's CPDF_SyntaxParser::ReadStream
      // asserts CHECK(ReadBlockAtOffset(...)) (`brk #0` crash) if m_GetBlock returns 0.
      // Zero-fill satisfies ReadBlockAtOffset while tainting this source so the Kotlin
      // caller immediately discards the page/document and surfaces a clean retryable state.
      failWithZeroFill(buffer, destOffset, maxReadable, error)
    }
  }

  override fun close() {
    closed.set(true)
  }
}
