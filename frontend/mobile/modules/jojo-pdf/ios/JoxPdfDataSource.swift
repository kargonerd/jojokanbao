import Foundation
import CoreGraphics

enum JojoPdfProtectionMode: String {
  case plain
  case jox
  case legacy
}

enum JojoJoxCodec {
  private static let joxSalt: UInt32 = 0x4a4f5831
  private static let legacySeed: UInt32 = 0x4a4f4a4f
  private static let pdfMagic: [UInt8] = [0x25, 0x50, 0x44, 0x46, 0x2d]

  static func fnv1a(_ key: String) -> UInt32 {
    let normalized = key.replacingOccurrences(of: "\\", with: "/")
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    var hash: UInt32 = 0x811c9dc5
    for byte in normalized.utf8 {
      hash ^= UInt32(byte)
      hash = hash &* 0x01000193
    }
    return hash
  }

  static func maskJoxByte(position: Int, seed: UInt32) -> UInt8 {
    var value = (UInt32(truncatingIfNeeded: position) &+ 0x9e3779b9) ^ seed ^ joxSalt
    value ^= value >> 16
    value = value &* 0x7feb352d
    value ^= value >> 15
    value = value &* 0x846ca68b
    value ^= value >> 16
    return UInt8(value & 0xff)
  }

  static func maskLegacyByte(position: Int) -> UInt8 {
    var x = (UInt32(truncatingIfNeeded: position) &+ 0x9e3779b9) ^ legacySeed
    x = (x ^ (x >> 16)) &* 0x7feb352d
    x = (x ^ (x >> 15)) &* 0x846ca68b
    return UInt8((x ^ (x >> 16)) & 0xff)
  }

  static func hasPdfMagic(_ data: Data) -> Bool {
    guard data.count >= pdfMagic.count else { return false }
    return data.prefix(pdfMagic.count).elementsEqual(pdfMagic)
  }

  static func decode(_ data: Data, mode: JojoPdfProtectionMode, joxObjectKey: String?, offset: Int) -> Data {
    switch mode {
    case .plain:
      return data
    case .jox:
      let seed = fnv1a(joxObjectKey ?? "")
      var bytes = [UInt8](data)
      for i in 0..<bytes.count {
        bytes[i] ^= maskJoxByte(position: offset + i, seed: seed)
      }
      return Data(bytes)
    case .legacy:
      var bytes = [UInt8](data)
      for i in 0..<bytes.count {
        bytes[i] ^= maskLegacyByte(position: offset + i)
      }
      return Data(bytes)
    }
  }

  static func detectInitial(_ raw: Data, joxObjectKey: String?) throws -> (JojoPdfProtectionMode, Data) {
    if hasPdfMagic(raw) {
      return (.plain, raw)
    }
    if let key = joxObjectKey, !key.isEmpty {
      let decoded = decode(raw, mode: .jox, joxObjectKey: key, offset: 0)
      if hasPdfMagic(decoded) {
        return (.jox, decoded)
      }
    }
    let legacy = decode(raw, mode: .legacy, joxObjectKey: nil, offset: 0)
    if hasPdfMagic(legacy) {
      return (.legacy, legacy)
    }
    throw NSError(domain: "JojoPdf", code: -2, userInfo: [
      NSLocalizedDescriptionKey: "CDN file is neither a plain PDF nor a JOJO protected PDF",
    ])
  }
}

final class JojoPdfRangeCache {
  static let shared = JojoPdfRangeCache()
  let blockSize = 256 * 1024
  private let lock = NSLock()
  private var memory = NSCache<NSString, NSData>()
  private let rootURL: URL

  private init() {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    rootURL = base.appendingPathComponent("jojo-pdf-blocks", isDirectory: true)
    try? FileManager.default.createDirectory(at: rootURL, withIntermediateDirectories: true)
    memory.totalCostLimit = 16 * 1024 * 1024
  }

  private func docKey(url: String, joxKey: String?) -> String {
    let raw = "\(url)|\(joxKey ?? "")"
    var hash: UInt64 = 0xcbf29ce484222325
    for b in raw.utf8 {
      hash ^= UInt64(b)
      hash = hash &* 0x100000001b3
    }
    return String(format: "%016llx", hash)
  }

  private func fetchRangeSync(url: URL, begin: Int, endExclusive: Int) throws -> (Data, Int?) {
    var request = URLRequest(url: url, timeoutInterval: 25)
    request.setValue("bytes=\(begin)-\(endExclusive - 1)", forHTTPHeaderField: "Range")
    let sem = DispatchSemaphore(value: 0)
    var outData: Data?
    var outResponse: HTTPURLResponse?
    var outError: Error?
    URLSession.shared.dataTask(with: request) { data, response, error in
      outData = data
      outResponse = response as? HTTPURLResponse
      outError = error
      sem.signal()
    }.resume()
    sem.wait()

    if let error = outError {
      throw error
    }
    guard let http = outResponse else {
      throw NSError(domain: "JojoPdf", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid HTTP response"])
    }
    guard http.statusCode == 206, let body = outData else {
      throw NSError(domain: "JojoPdf", code: http.statusCode, userInfo: [
        NSLocalizedDescriptionKey: "PDF range request failed with HTTP \(http.statusCode)",
      ])
    }
    var total: Int? = nil
    if let cr = http.value(forHTTPHeaderField: "Content-Range"),
       let slash = cr.lastIndex(of: "/") {
      total = Int(cr[cr.index(after: slash)...].trimmingCharacters(in: .whitespaces))
    }
    return (body, total)
  }

  func exportFullPdf(
    urlString: String,
    joxObjectKey: String?,
    filename: String,
    onProgress: @escaping (Int, Int) -> Void
  ) throws -> (URL, Int) {
    guard let url = URL(string: urlString) else {
      throw NSError(domain: "JojoPdf", code: -3, userInfo: [NSLocalizedDescriptionKey: "Invalid PDF URL"])
    }
    let (firstRaw, rangeTotal) = try fetchRangeSync(url: url, begin: 0, endExclusive: blockSize)
    let (mode, firstDecoded) = try JojoJoxCodec.detectInitial(firstRaw, joxObjectKey: joxObjectKey)
    let totalLength = rangeTotal ?? firstDecoded.count
    let exportDir = rootURL.deletingLastPathComponent().appendingPathComponent("jojo-pdf-exports", isDirectory: true)
    try FileManager.default.createDirectory(at: exportDir, withIntermediateDirectories: true)
    let safeName = filename.hasSuffix(".pdf") ? filename : "\(filename).pdf"
    let destURL = exportDir.appendingPathComponent(safeName)
    var fullData = Data(capacity: totalLength)
    fullData.append(firstDecoded)
    onProgress(min(fullData.count, totalLength), totalLength)

    var offset = firstDecoded.count
    while offset < totalLength {
      let nextEnd = min(offset + blockSize, totalLength)
      let (chunkRaw, _) = try fetchRangeSync(url: url, begin: offset, endExclusive: nextEnd)
      let decoded = JojoJoxCodec.decode(chunkRaw, mode: mode, joxObjectKey: joxObjectKey, offset: offset)
      fullData.append(decoded)
      offset += decoded.count
      onProgress(min(offset, totalLength), totalLength)
    }
    try fullData.write(to: destURL, options: .atomic)
    return (destURL, totalLength)
  }

  func makeDataProvider(urlString: String, joxObjectKey: String?) throws -> CGDataProvider {
    guard let url = URL(string: urlString) else {
      throw NSError(domain: "JojoPdf", code: -3, userInfo: [NSLocalizedDescriptionKey: "Invalid PDF URL"])
    }
    let key = docKey(url: urlString, joxKey: joxObjectKey)
    let (firstRaw, rangeTotal) = try fetchRangeSync(url: url, begin: 0, endExclusive: blockSize)
    let (mode, firstDecoded) = try JojoJoxCodec.detectInitial(firstRaw, joxObjectKey: joxObjectKey)
    let totalLength = rangeTotal ?? firstDecoded.count
    memory.setObject(firstDecoded as NSData, forKey: "\(key):0" as NSString, cost: firstDecoded.count)

    final class ProviderBox {
      let cache: JojoPdfRangeCache
      let url: URL
      let key: String
      let joxKey: String?
      let mode: JojoPdfProtectionMode
      let totalLength: Int

      init(cache: JojoPdfRangeCache, url: URL, key: String, joxKey: String?, mode: JojoPdfProtectionMode, totalLength: Int) {
        self.cache = cache
        self.url = url
        self.key = key
        self.joxKey = joxKey
        self.mode = mode
        self.totalLength = totalLength
      }
    }

    let box = ProviderBox(cache: self, url: url, key: key, joxKey: joxObjectKey, mode: mode, totalLength: totalLength)
    let info = Unmanaged.passRetained(box).toOpaque()

    var callbacks = CGDataProviderDirectCallbacks(
      version: 0,
      getBytePointer: nil,
      releaseBytePointer: nil,
      getBytesAtPosition: { infoPtr, buffer, position, count -> Int in
        guard let infoPtr = infoPtr else { return 0 }
        let ctx = Unmanaged<ProviderBox>.fromOpaque(infoPtr).takeUnretainedValue()
        let start = Int(position)
        if start < 0 || start >= ctx.totalLength || count == 0 { return 0 }
        let readable = min(count, ctx.totalLength - start)
        var written = 0
        var cur = start
        while written < readable {
          let blockIdx = cur / ctx.cache.blockSize
          let offsetInBlock = cur % ctx.cache.blockSize
          let blockStart = blockIdx * ctx.cache.blockSize
          let expected = min(ctx.cache.blockSize, ctx.totalLength - blockStart)
          let memKey = "\(ctx.key):\(blockIdx)" as NSString
          let blockData: Data
          if let hit = ctx.cache.memory.object(forKey: memKey) {
            blockData = hit as Data
          } else {
            let diskURL = ctx.cache.rootURL.appendingPathComponent("\(ctx.key).\(blockIdx).bin")
            if let diskData = try? Data(contentsOf: diskURL), diskData.count == expected {
              ctx.cache.memory.setObject(diskData as NSData, forKey: memKey, cost: diskData.count)
              blockData = diskData
            } else if let fetched = try? ctx.cache.fetchRangeSync(url: ctx.url, begin: blockStart, endExclusive: blockStart + expected) {
              let decoded = JojoJoxCodec.decode(fetched.0, mode: ctx.mode, joxObjectKey: ctx.joxKey, offset: blockStart)
              try? decoded.write(to: diskURL, options: .atomic)
              ctx.cache.memory.setObject(decoded as NSData, forKey: memKey, cost: decoded.count)
              blockData = decoded
            } else {
              break
            }
          }
          let avail = max(0, blockData.count - offsetInBlock)
          if avail == 0 { break }
          let toCopy = min(readable - written, avail)
          blockData.withUnsafeBytes { rawPtr in
            if let base = rawPtr.baseAddress {
              memcpy(buffer.advanced(by: written), base.advanced(by: offsetInBlock), toCopy)
            }
          }
          written += toCopy
          cur += toCopy
        }
        return written
      },
      releaseInfo: { infoPtr in
        guard let infoPtr = infoPtr else { return }
        Unmanaged<ProviderBox>.fromOpaque(infoPtr).release()
      }
    )

    guard let provider = CGDataProvider(directInfo: info, size: off_t(totalLength), callbacks: &callbacks) else {
      Unmanaged<ProviderBox>.fromOpaque(info).release()
      throw NSError(domain: "JojoPdf", code: -4, userInfo: [NSLocalizedDescriptionKey: "Unable to create CGDataProvider"])
    }
    return provider
  }
}
