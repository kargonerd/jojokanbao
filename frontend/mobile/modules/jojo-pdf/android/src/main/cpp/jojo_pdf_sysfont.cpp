#include <jni.h>
#include <android/log.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

namespace {

constexpr const char* kLogTag = "JojoPdfSysFont";

using FPDF_BOOL = int;

struct FPDF_SYSFONTINFO {
  int version;
  void (*Release)(FPDF_SYSFONTINFO* pThis);
  void (*EnumFonts)(FPDF_SYSFONTINFO* pThis, void* pMapper);
  void* (*MapFont)(
      FPDF_SYSFONTINFO* pThis,
      int weight,
      FPDF_BOOL bItalic,
      int charset,
      int pitch_family,
      const char* face,
      FPDF_BOOL* bExact);
  void* (*GetFont)(FPDF_SYSFONTINFO* pThis, const char* face);
  unsigned long (*GetFontData)(
      FPDF_SYSFONTINFO* pThis,
      void* hFont,
      unsigned int table,
      unsigned char* buffer,
      unsigned long buf_size);
  unsigned long (*GetFaceName)(
      FPDF_SYSFONTINFO* pThis,
      void* hFont,
      char* buffer,
      unsigned long buf_size);
  int (*GetFontCharset)(FPDF_SYSFONTINFO* pThis, void* hFont);
  void (*DeleteFont)(FPDF_SYSFONTINFO* pThis, void* hFont);
};

using FnInitLibrary = void (*)();
using FnGetDefaultSystemFontInfo = FPDF_SYSFONTINFO* (*)();
using FnSetSystemFontInfo = void (*)(FPDF_SYSFONTINFO*);

constexpr int kCharsetShiftJis = 128;
constexpr int kCharsetHangeul = 129;
constexpr int kCharsetGb2312 = 134;
constexpr int kCharsetChineseBig5 = 136;

enum class CjkRole : int {
  kScSerif = 0,
  kScSans = 1,
  kScSansBold = 2,
  kTcSerif = 3,
  kTcSans = 4,
  kJpSerif = 5,
  kJpSans = 6,
  kKrSerif = 7,
  kKrSans = 8,
  kCount = 9,
};

struct SfntTableRecord {
  uint32_t tag;
  uint32_t checkSum;
  uint32_t origOffset;
  uint32_t length;
  uint32_t rebuiltOffset;
};

struct MappedFontFile {
  std::string path;
  const uint8_t* data = nullptr;
  size_t size = 0;
};

struct CjkFontSlot {
  std::string faceName;
  int charset = kCharsetGb2312;
  const MappedFontFile* file = nullptr;
  uint32_t faceHeaderOffset = 0;
  std::vector<SfntTableRecord> tables;
  size_t rebuiltTotalSize = 0;
};

struct FontHandleWrapper {
  bool isCustom = false;
  void* defaultHandle = nullptr;
  const CjkFontSlot* cjkSlot = nullptr;
};

std::mutex g_mutex;
bool g_installed = false;
FPDF_SYSFONTINFO* g_defaultInfo = nullptr;
FPDF_SYSFONTINFO g_jojoFontInfo{};
std::vector<MappedFontFile*> g_mappedFiles;
CjkFontSlot* g_slots[static_cast<int>(CjkRole::kCount)] = {nullptr};

uint16_t readBe16(const uint8_t* p) {
  return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}

uint32_t readBe32(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

void writeBe32(uint8_t* p, uint32_t v) {
  p[0] = static_cast<uint8_t>((v >> 24) & 0xff);
  p[1] = static_cast<uint8_t>((v >> 16) & 0xff);
  p[2] = static_cast<uint8_t>((v >> 8) & 0xff);
  p[3] = static_cast<uint8_t>(v & 0xff);
}

size_t align4(size_t n) {
  return (n + 3u) & ~static_cast<size_t>(3u);
}

const MappedFontFile* getOrMapFileLocked(const std::string& path) {
  for (const MappedFontFile* existing : g_mappedFiles) {
    if (existing->path == path) return existing;
  }
  int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
  if (fd < 0) return nullptr;
  struct stat st {};
  if (::fstat(fd, &st) != 0 || st.st_size < 64) {
    ::close(fd);
    return nullptr;
  }
  size_t len = static_cast<size_t>(st.st_size);
  void* mapped = ::mmap(nullptr, len, PROT_READ, MAP_PRIVATE, fd, 0);
  ::close(fd);
  if (mapped == MAP_FAILED || mapped == nullptr) {
    return nullptr;
  }
  auto* entry = new MappedFontFile();
  entry->path = path;
  entry->data = static_cast<const uint8_t*>(mapped);
  entry->size = len;
  g_mappedFiles.push_back(entry);
  return entry;
}

CjkFontSlot* createCjkSlotLocked(
    const std::string& path,
    int ttcIndex,
    int charset,
    const std::string& faceName) {
  const MappedFontFile* file = getOrMapFileLocked(path);
  if (!file) return nullptr;
  const uint8_t* base = file->data;
  const size_t total = file->size;
  if (total < 12) return nullptr;

  uint32_t magic = readBe32(base);
  uint32_t faceOffset = 0;
  if (magic == 0x74746366u) { // 'ttcf'
    if (total < 16) return nullptr;
    uint32_t numFaces = readBe32(base + 8);
    if (numFaces == 0 || static_cast<uint32_t>(ttcIndex) >= numFaces) {
      return nullptr;
    }
    size_t idxPos = 12u + static_cast<size_t>(ttcIndex) * 4u;
    if (idxPos + 4u > total) return nullptr;
    faceOffset = readBe32(base + idxPos);
  } else if (magic == 0x00010000u || magic == 0x4f54544fu || magic == 0x74727565u) {
    faceOffset = 0;
  } else {
    return nullptr;
  }

  if (faceOffset + 12u > total) return nullptr;
  uint16_t numTables = readBe16(base + faceOffset + 4u);
  if (numTables == 0 || numTables > 128) return nullptr;
  size_t dirEnd = static_cast<size_t>(faceOffset) + 12u + static_cast<size_t>(numTables) * 16u;
  if (dirEnd > total) return nullptr;

  std::vector<SfntTableRecord> tables;
  tables.reserve(numTables);
  size_t cursor = 12u + static_cast<size_t>(numTables) * 16u;

  for (uint16_t i = 0; i < numTables; ++i) {
    const uint8_t* rec = base + faceOffset + 12u + static_cast<size_t>(i) * 16u;
    uint32_t tag = readBe32(rec);
    uint32_t checkSum = readBe32(rec + 4u);
    uint32_t origOffset = readBe32(rec + 8u);
    uint32_t length = readBe32(rec + 12u);
    if (static_cast<size_t>(origOffset) + static_cast<size_t>(length) > total) {
      return nullptr;
    }
    SfntTableRecord entry{};
    entry.tag = tag;
    entry.checkSum = checkSum;
    entry.origOffset = origOffset;
    entry.length = length;
    entry.rebuiltOffset = static_cast<uint32_t>(cursor);
    tables.push_back(entry);
    cursor += align4(length);
  }

  auto* slot = new CjkFontSlot();
  slot->faceName = faceName;
  slot->charset = charset;
  slot->file = file;
  slot->faceHeaderOffset = faceOffset;
  slot->tables = std::move(tables);
  slot->rebuiltTotalSize = cursor;
  return slot;
}

std::string toLowerAscii(const char* s) {
  if (!s) return {};
  std::string out(s);
  if (!out.empty() && out[0] == '@') {
    out.erase(0, 1);
  }
  auto plusPos = out.find('+');
  if (plusPos == 6) {
    bool subsetTag = true;
    for (size_t i = 0; i < 6; ++i) {
      if (!std::isupper(static_cast<unsigned char>(out[i]))) {
        subsetTag = false;
        break;
      }
    }
    if (subsetTag) out.erase(0, 7);
  }
  for (char& c : out) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return out;
}

bool containsBytes(const char* haystack, const char* needle, size_t needleLen) {
  if (!haystack || needleLen == 0) return false;
  size_t hayLen = std::strlen(haystack);
  if (hayLen < needleLen) return false;
  for (size_t i = 0; i + needleLen <= hayLen; ++i) {
    if (std::memcmp(haystack + i, needle, needleLen) == 0) return true;
  }
  return false;
}

enum class FaceStyleHint {
  kNone,
  kCjkSerif,
  kCjkSans,
};

FaceStyleHint classifyFaceName(const char* rawFace, int* inferredCharset) {
  if (!rawFace || rawFace[0] == '\0') return FaceStyleHint::kNone;
  std::string lower = toLowerAscii(rawFace);

  // UTF-8 and GBK/GB2312 byte sequences for Chinese font families (2+ char words only).
  // Sans keywords are checked before Serif so faces like 华文细黑 / 方正黑体 map to Sans.
  if (containsBytes(rawFace, "\xE9\xBB\x91\xE4\xBD\x93", 6) || // 黑体
      containsBytes(rawFace, "\xBA\xDA\xCC\xE5", 4) ||
      containsBytes(rawFace, "\xE9\x9B\x85\xE9\xBB\x91", 6) || // 雅黑
      containsBytes(rawFace, "\xD1\xC5\xBA\xDA", 4) ||
      containsBytes(rawFace, "\xE7\xBB\x86\xE9\xBB\x91", 6) || // 细黑
      containsBytes(rawFace, "\xCF\xB8\xBA\xDA", 4) ||
      containsBytes(rawFace, "\xE4\xB8\xAD\xE9\xBB\x91", 6) || // 中黑
      containsBytes(rawFace, "\xD6\xD0\xBA\xDA", 4) ||
      containsBytes(rawFace, "\xE5\xA4\xA7\xE9\xBB\x91", 6) || // 大黑
      containsBytes(rawFace, "\xB4\xF3\xBA\xDA", 4) ||
      containsBytes(rawFace, "\xE7\xB2\x97\xE9\xBB\x91", 6) || // 粗黑
      containsBytes(rawFace, "\xB4\xD6\xBA\xDA", 4) ||
      containsBytes(rawFace, "\xE7\xAD\x89\xE7\xBA\xBF", 6) || // 等线
      containsBytes(rawFace, "\xB5\xC8\xCF\xDF", 4) ||
      containsBytes(rawFace, "\xE5\xB9\xBC\xE5\x9C\x86", 6) || // 幼圆
      containsBytes(rawFace, "\xD3\xD7\xD4\xB2", 4) ||
      containsBytes(rawFace, "\xE5\x9C\x86\xE4\xBD\x93", 6) || // 圆体
      containsBytes(rawFace, "\xD4\xB2\xCC\xE5", 4) ||
      lower.find("simhei") != std::string::npos ||
      lower.find("stheit") != std::string::npos ||
      lower.find("stxihei") != std::string::npos ||
      lower.find("heiti") != std::string::npos ||
      lower.find("yahei") != std::string::npos ||
      lower.find("dengxian") != std::string::npos ||
      lower.find("youyuan") != std::string::npos ||
      lower.find("simyou") != std::string::npos ||
      lower.find("yuanti") != std::string::npos ||
      lower.find("fzht") != std::string::npos ||
      lower.find("fzlt") != std::string::npos ||
      lower.find("fzxh") != std::string::npos ||
      lower.find("fzyh") != std::string::npos ||
      lower.find("fzdh") != std::string::npos ||
      lower.find("fzyt") != std::string::npos ||
      lower.find("pingfang") != std::string::npos ||
      lower.find("notosanscjk") != std::string::npos ||
      lower.find("sourcehansans") != std::string::npos ||
      lower.find("wenquanyi") != std::string::npos ||
      lower.find("droidsansfallback") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetGb2312;
    return FaceStyleHint::kCjkSans;
  }

  if (containsBytes(rawFace, "\xE5\xAE\x8B\xE4\xBD\x93", 6) || // 宋体
      containsBytes(rawFace, "\xCB\xCE\xCC\xE5", 4) ||
      containsBytes(rawFace, "\xE6\x96\xB0\xE5\xAE\x8B", 6) || // 新宋
      containsBytes(rawFace, "\xD0\xC2\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE6\x8A\xA5\xE5\xAE\x8B", 6) || // 报宋
      containsBytes(rawFace, "\xB1\xA8\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE4\xB9\xA6\xE5\xAE\x8B", 6) || // 书宋
      containsBytes(rawFace, "\xCA\xE9\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE6\xA0\x87\xE5\xAE\x8B", 6) || // 标宋
      containsBytes(rawFace, "\xB1\xEA\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE4\xB8\xAD\xE5\xAE\x8B", 6) || // 中宋
      containsBytes(rawFace, "\xD6\xD0\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE6\xA5\xB7\xE4\xBD\x93", 6) || // 楷体
      containsBytes(rawFace, "\xBF\xAC\xCC\xE5", 4) ||
      containsBytes(rawFace, "\xE4\xBB\xBF\xE5\xAE\x8B", 6) || // 仿宋
      containsBytes(rawFace, "\xB7\xC2\xCB\xCE", 4) ||
      containsBytes(rawFace, "\xE9\x9A\xB6\xE4\xB9\xA6", 6) || // 隶书
      containsBytes(rawFace, "\xC1\xA5\xCA\xE9", 4) ||
      containsBytes(rawFace, "\xE9\xAD\x8F\xE7\xA2\x91", 6) || // 魏碑
      containsBytes(rawFace, "\xCE\xBA\xB1\xAE", 4) ||
      containsBytes(rawFace, "\xE8\xA1\x8C\xE6\xA5\xB7", 6) || // 行楷
      containsBytes(rawFace, "\xD0\xD0\xBF\xAC", 4) ||
      containsBytes(rawFace, "\xE5\xBD\xA9\xE4\xBA\x91", 6) || // 彩云
      containsBytes(rawFace, "\xB2\xCA\xD4\xC6", 4) ||
      containsBytes(rawFace, "\xE7\x90\xA5\xE7\x8F\x80", 6) || // 琥珀
      containsBytes(rawFace, "\xE7\xFA\xE7\xEA", 4) ||
      containsBytes(rawFace, "\xE5\x8D\x8E\xE6\x96\x87", 6) || // 华文
      containsBytes(rawFace, "\xBB\xAA\xCE\xC4", 4) ||
      containsBytes(rawFace, "\xE6\x96\xB9\xE6\xAD\xA3", 6) || // 方正
      containsBytes(rawFace, "\xB7\xBD\xD5\xFD", 4) ||
      lower.find("gb2312") != std::string::npos ||
      lower.find("gbk") != std::string::npos ||
      lower.find("gb18030") != std::string::npos ||
      lower.find("gb1") != std::string::npos ||
      lower.find("simsun") != std::string::npos ||
      lower.find("nsimsun") != std::string::npos ||
      lower.find("baosong") != std::string::npos ||
      lower.find("simli") != std::string::npos ||
      lower.find("lisu") != std::string::npos ||
      lower.find("simfang") != std::string::npos ||
      lower.find("fangsong") != std::string::npos ||
      lower.find("kaiti") != std::string::npos ||
      lower.find("simkai") != std::string::npos ||
      lower.find("stsong") != std::string::npos ||
      lower.find("stzhongsong") != std::string::npos ||
      lower.find("stkaiti") != std::string::npos ||
      lower.find("stfangsong") != std::string::npos ||
      lower.find("stxinwei") != std::string::npos ||
      lower.find("stxingkai") != std::string::npos ||
      lower.find("stliti") != std::string::npos ||
      lower.find("stcaiyun") != std::string::npos ||
      lower.find("sthupo") != std::string::npos ||
      lower.find("songti") != std::string::npos ||
      lower.find("huatian") != std::string::npos ||
      lower.find("notoserifcjk") != std::string::npos ||
      lower.find("sourcehanserif") != std::string::npos ||
      (lower.rfind("fz", 0) == 0 && lower.find("--") != std::string::npos)) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetGb2312;
    return FaceStyleHint::kCjkSerif;
  }

  if (lower.find("mingliu") != std::string::npos ||
      lower.find("pmingliu") != std::string::npos ||
      lower.find("dfkai") != std::string::npos ||
      lower.find("msung") != std::string::npos ||
      lower.find("cns1") != std::string::npos ||
      lower.find("big5") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetChineseBig5;
    return FaceStyleHint::kCjkSerif;
  }

  if (lower.find("jhenghei") != std::string::npos ||
      lower.find("mhei") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetChineseBig5;
    return FaceStyleHint::kCjkSans;
  }

  if (lower.find("mincho") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetShiftJis;
    return FaceStyleHint::kCjkSerif;
  }
  if (lower.find("gothic") != std::string::npos || lower.find("meiryo") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetShiftJis;
    return FaceStyleHint::kCjkSans;
  }
  if (lower.find("batang") != std::string::npos || lower.find("myeongjo") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetHangeul;
    return FaceStyleHint::kCjkSerif;
  }
  if (lower.find("dotum") != std::string::npos || lower.find("gulim") != std::string::npos ||
      lower.find("malgun") != std::string::npos) {
    if (inferredCharset && *inferredCharset == 0) *inferredCharset = kCharsetHangeul;
    return FaceStyleHint::kCjkSans;
  }

  return FaceStyleHint::kNone;
}

const CjkFontSlot* firstNonNullSlot(std::initializer_list<CjkRole> roles) {
  for (CjkRole role : roles) {
    const CjkFontSlot* s = g_slots[static_cast<int>(role)];
    if (s != nullptr) return s;
  }
  return nullptr;
}

const CjkFontSlot* selectCjkSlot(
    int weight,
    int charset,
    int pitchFamily,
    const char* face,
    FaceStyleHint hint) {
  std::string lower = toLowerAscii(face);
  bool boldWanted = weight >= 600 || lower.find("bold") != std::string::npos || lower.find("heavy") != std::string::npos;
  // PDF FontDescriptor Flags bit 1 (value 2) = Serif; FF_ROMAN = (1 << 4)
  bool serifByPitch = ((pitchFamily & 0x02) != 0) || ((pitchFamily & 0xf0) == 0x10);
  bool preferSans = (hint == FaceStyleHint::kCjkSans) ||
                    (hint == FaceStyleHint::kNone && !serifByPitch && boldWanted);

  switch (charset) {
    case kCharsetChineseBig5:
      return preferSans
          ? firstNonNullSlot({CjkRole::kTcSans, CjkRole::kTcSerif, CjkRole::kScSans, CjkRole::kScSerif})
          : firstNonNullSlot({CjkRole::kTcSerif, CjkRole::kTcSans, CjkRole::kScSerif, CjkRole::kScSans});
    case kCharsetShiftJis:
      return preferSans
          ? firstNonNullSlot({CjkRole::kJpSans, CjkRole::kJpSerif, CjkRole::kScSans, CjkRole::kScSerif})
          : firstNonNullSlot({CjkRole::kJpSerif, CjkRole::kJpSans, CjkRole::kScSerif, CjkRole::kScSans});
    case kCharsetHangeul:
      return preferSans
          ? firstNonNullSlot({CjkRole::kKrSans, CjkRole::kKrSerif, CjkRole::kScSans, CjkRole::kScSerif})
          : firstNonNullSlot({CjkRole::kKrSerif, CjkRole::kKrSans, CjkRole::kScSerif, CjkRole::kScSans});
    case kCharsetGb2312:
    default:
      if (preferSans) {
        if (boldWanted) {
          return firstNonNullSlot({CjkRole::kScSansBold, CjkRole::kScSans, CjkRole::kScSerif});
        }
        return firstNonNullSlot({CjkRole::kScSans, CjkRole::kScSerif, CjkRole::kScSansBold});
      }
      // Historical newspapers predominantly use Songti / Kaiti / FangSong serif faces.
      return firstNonNullSlot({CjkRole::kScSerif, CjkRole::kScSans, CjkRole::kTcSerif, CjkRole::kJpSerif});
  }
}

void cbRelease(FPDF_SYSFONTINFO* /*pThis*/) {
  // Singleton lives for the process lifetime alongside PDFium globals.
}

void cbEnumFonts(FPDF_SYSFONTINFO* /*pThis*/, void* pMapper) {
  if (g_defaultInfo && g_defaultInfo->EnumFonts) {
    g_defaultInfo->EnumFonts(g_defaultInfo, pMapper);
  }
}

void* cbMapFont(
    FPDF_SYSFONTINFO* /*pThis*/,
    int weight,
    FPDF_BOOL bItalic,
    int charset,
    int pitch_family,
    const char* face,
    FPDF_BOOL* bExact) {
  int inferredCharset = 0;
  FaceStyleHint hint = classifyFaceName(face, &inferredCharset);
  bool isCjkCharset = (charset == kCharsetGb2312 ||
                       charset == kCharsetChineseBig5 ||
                       charset == kCharsetShiftJis ||
                       charset == kCharsetHangeul);

  if (isCjkCharset || hint != FaceStyleHint::kNone) {
    int effectiveCharset = isCjkCharset ? charset : inferredCharset;
    const CjkFontSlot* slot = selectCjkSlot(weight, effectiveCharset, pitch_family, face, hint);
    if (slot != nullptr) {
      if (bExact) *bExact = 0;
      auto* wrapper = new FontHandleWrapper();
      wrapper->isCustom = true;
      wrapper->cjkSlot = slot;
      return wrapper;
    }
  }

  if (g_defaultInfo && g_defaultInfo->MapFont) {
    void* defHandle = g_defaultInfo->MapFont(
        g_defaultInfo, weight, bItalic, charset, pitch_family, face, bExact);
    if (defHandle != nullptr) {
      auto* wrapper = new FontHandleWrapper();
      wrapper->isCustom = false;
      wrapper->defaultHandle = defHandle;
      return wrapper;
    }
  }

  const CjkFontSlot* fallback = firstNonNullSlot({CjkRole::kScSans, CjkRole::kScSerif});
  if (fallback != nullptr) {
    if (bExact) *bExact = 0;
    auto* wrapper = new FontHandleWrapper();
    wrapper->isCustom = true;
    wrapper->cjkSlot = fallback;
    return wrapper;
  }
  return nullptr;
}

void* cbGetFont(FPDF_SYSFONTINFO* /*pThis*/, const char* face) {
  int inferredCharset = 0;
  FaceStyleHint hint = classifyFaceName(face, &inferredCharset);
  if (hint != FaceStyleHint::kNone) {
    const CjkFontSlot* slot = selectCjkSlot(400, inferredCharset, 0, face, hint);
    if (slot != nullptr) {
      auto* wrapper = new FontHandleWrapper();
      wrapper->isCustom = true;
      wrapper->cjkSlot = slot;
      return wrapper;
    }
  }

  if (g_defaultInfo && g_defaultInfo->GetFont) {
    void* defHandle = g_defaultInfo->GetFont(g_defaultInfo, face);
    if (defHandle != nullptr) {
      auto* wrapper = new FontHandleWrapper();
      wrapper->isCustom = false;
      wrapper->defaultHandle = defHandle;
      return wrapper;
    }
  }
  return nullptr;
}

unsigned long cbGetFontData(
    FPDF_SYSFONTINFO* /*pThis*/,
    void* hFont,
    unsigned int table,
    unsigned char* buffer,
    unsigned long buf_size) {
  if (!hFont) return 0;
  auto* wrapper = static_cast<FontHandleWrapper*>(hFont);
  if (!wrapper->isCustom) {
    if (g_defaultInfo && g_defaultInfo->GetFontData) {
      return g_defaultInfo->GetFontData(
          g_defaultInfo, wrapper->defaultHandle, table, buffer, buf_size);
    }
    return 0;
  }

  const CjkFontSlot* slot = wrapper->cjkSlot;
  if (!slot || !slot->file || !slot->file->data) return 0;
  const uint8_t* base = slot->file->data;

  if (table != 0u) {
    for (const SfntTableRecord& rec : slot->tables) {
      if (rec.tag == table) {
        if (buffer != nullptr && buf_size >= static_cast<unsigned long>(rec.length)) {
          std::memcpy(buffer, base + rec.origOffset, rec.length);
        }
        return static_cast<unsigned long>(rec.length);
      }
    }
    return 0;
  }

  // table == 0: synthesize a standalone single-face SFNT so PDFium opens the exact CJK face
  // rather than face 0 of an Android .ttc font collection.
  const size_t totalNeeded = slot->rebuiltTotalSize;
  if (buffer == nullptr || buf_size < static_cast<unsigned long>(totalNeeded)) {
    return static_cast<unsigned long>(totalNeeded);
  }

  // Copy 12-byte Offset Table header from the selected face.
  std::memcpy(buffer, base + slot->faceHeaderOffset, 12u);
  const size_t numTables = slot->tables.size();
  for (size_t i = 0; i < numTables; ++i) {
    const SfntTableRecord& rec = slot->tables[i];
    uint8_t* outRec = buffer + 12u + i * 16u;
    writeBe32(outRec, rec.tag);
    writeBe32(outRec + 4u, rec.checkSum);
    writeBe32(outRec + 8u, rec.rebuiltOffset);
    writeBe32(outRec + 12u, rec.length);
  }

  for (const SfntTableRecord& rec : slot->tables) {
    if (rec.length > 0) {
      std::memcpy(buffer + rec.rebuiltOffset, base + rec.origOffset, rec.length);
    }
    size_t padded = align4(rec.length);
    if (padded > rec.length) {
      std::memset(buffer + rec.rebuiltOffset + rec.length, 0, padded - rec.length);
    }
  }

  return static_cast<unsigned long>(totalNeeded);
}

unsigned long cbGetFaceName(
    FPDF_SYSFONTINFO* /*pThis*/,
    void* hFont,
    char* buffer,
    unsigned long buf_size) {
  if (!hFont) return 0;
  auto* wrapper = static_cast<FontHandleWrapper*>(hFont);
  if (!wrapper->isCustom) {
    if (g_defaultInfo && g_defaultInfo->GetFaceName) {
      return g_defaultInfo->GetFaceName(g_defaultInfo, wrapper->defaultHandle, buffer, buf_size);
    }
    return 0;
  }
  const CjkFontSlot* slot = wrapper->cjkSlot;
  if (!slot) return 0;
  const unsigned long needed = static_cast<unsigned long>(slot->faceName.size() + 1u);
  if (buffer != nullptr && buf_size >= needed) {
    std::memcpy(buffer, slot->faceName.c_str(), needed);
  }
  return needed;
}

int cbGetFontCharset(FPDF_SYSFONTINFO* /*pThis*/, void* hFont) {
  if (!hFont) return 0;
  auto* wrapper = static_cast<FontHandleWrapper*>(hFont);
  if (!wrapper->isCustom) {
    if (g_defaultInfo && g_defaultInfo->GetFontCharset) {
      return g_defaultInfo->GetFontCharset(g_defaultInfo, wrapper->defaultHandle);
    }
    return 0;
  }
  return wrapper->cjkSlot ? wrapper->cjkSlot->charset : kCharsetGb2312;
}

void cbDeleteFont(FPDF_SYSFONTINFO* /*pThis*/, void* hFont) {
  if (!hFont) return;
  auto* wrapper = static_cast<FontHandleWrapper*>(hFont);
  if (!wrapper->isCustom && wrapper->defaultHandle != nullptr) {
    if (g_defaultInfo && g_defaultInfo->DeleteFont) {
      g_defaultInfo->DeleteFont(g_defaultInfo, wrapper->defaultHandle);
    }
  }
  delete wrapper;
}

} // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_expo_modules_jojopdf_JojoPdfSystemFontInstaller_nativeInstallCjkFonts(
    JNIEnv* env,
    jobject /*thiz*/,
    jintArray rolesArr,
    jobjectArray pathsArr,
    jintArray ttcIndicesArr,
    jintArray charsetsArr,
    jobjectArray faceNamesArr) {
  std::lock_guard<std::mutex> lock(g_mutex);
  if (g_installed) {
    return JNI_TRUE;
  }

  void* pdfiumHandle = ::dlopen("libpdfium.so", RTLD_LAZY | RTLD_NOLOAD);
  if (!pdfiumHandle) {
    pdfiumHandle = ::dlopen("libpdfium.so", RTLD_LAZY);
  }
  if (!pdfiumHandle) {
    __android_log_print(ANDROID_LOG_WARN, kLogTag, "dlopen(libpdfium.so) failed: %s", ::dlerror());
    return JNI_FALSE;
  }

  auto initLibraryFn = reinterpret_cast<FnInitLibrary>(
      ::dlsym(pdfiumHandle, "FPDF_InitLibrary"));
  auto getDefaultFn = reinterpret_cast<FnGetDefaultSystemFontInfo>(
      ::dlsym(pdfiumHandle, "FPDF_GetDefaultSystemFontInfo"));
  auto setFontInfoFn = reinterpret_cast<FnSetSystemFontInfo>(
      ::dlsym(pdfiumHandle, "FPDF_SetSystemFontInfo"));
  if (!initLibraryFn || !getDefaultFn || !setFontInfoFn) {
    __android_log_print(ANDROID_LOG_WARN, kLogTag, "dlsym PDFium font symbols failed");
    return JNI_FALSE;
  }
  // FPDF_InitLibrary() is idempotent in libpdfium.so; calling it here guarantees
  // CFX_GEModule::Get() is initialized before FPDF_GetDefaultSystemFontInfo().
  initLibraryFn();

  const jsize count = env->GetArrayLength(rolesArr);
  jint* roles = env->GetIntArrayElements(rolesArr, nullptr);
  jint* ttcIndices = env->GetIntArrayElements(ttcIndicesArr, nullptr);
  jint* charsets = env->GetIntArrayElements(charsetsArr, nullptr);

  int registeredCount = 0;
  for (jsize i = 0; i < count; ++i) {
    int role = roles[i];
    if (role < 0 || role >= static_cast<int>(CjkRole::kCount)) continue;
    auto jPath = static_cast<jstring>(env->GetObjectArrayElement(pathsArr, i));
    auto jFace = static_cast<jstring>(env->GetObjectArrayElement(faceNamesArr, i));
    if (!jPath || !jFace) continue;

    const char* pathChars = env->GetStringUTFChars(jPath, nullptr);
    const char* faceChars = env->GetStringUTFChars(jFace, nullptr);
    std::string pathStr(pathChars ? pathChars : "");
    std::string faceStr(faceChars ? faceChars : "");
    if (pathChars) env->ReleaseStringUTFChars(jPath, pathChars);
    if (faceChars) env->ReleaseStringUTFChars(jFace, faceChars);
    env->DeleteLocalRef(jPath);
    env->DeleteLocalRef(jFace);

    if (pathStr.empty() || faceStr.empty()) continue;
    CjkFontSlot* slot = createCjkSlotLocked(pathStr, ttcIndices[i], charsets[i], faceStr);
    if (slot != nullptr) {
      g_slots[role] = slot;
      registeredCount++;
    }
  }

  env->ReleaseIntArrayElements(rolesArr, roles, JNI_ABORT);
  env->ReleaseIntArrayElements(ttcIndicesArr, ttcIndices, JNI_ABORT);
  env->ReleaseIntArrayElements(charsetsArr, charsets, JNI_ABORT);

  if (registeredCount == 0) {
    __android_log_print(ANDROID_LOG_WARN, kLogTag, "No CJK system font slots could be mapped");
    return JNI_FALSE;
  }

  g_defaultInfo = getDefaultFn();
  std::memset(&g_jojoFontInfo, 0, sizeof(g_jojoFontInfo));
  g_jojoFontInfo.version = 1;
  g_jojoFontInfo.Release = cbRelease;
  g_jojoFontInfo.EnumFonts = cbEnumFonts;
  g_jojoFontInfo.MapFont = cbMapFont;
  g_jojoFontInfo.GetFont = cbGetFont;
  g_jojoFontInfo.GetFontData = cbGetFontData;
  g_jojoFontInfo.GetFaceName = cbGetFaceName;
  g_jojoFontInfo.GetFontCharset = cbGetFontCharset;
  g_jojoFontInfo.DeleteFont = cbDeleteFont;

  setFontInfoFn(&g_jojoFontInfo);
  g_installed = true;
  __android_log_print(
      ANDROID_LOG_INFO,
      kLogTag,
      "Installed PDFium CJK system font fallback (%d font roles mapped)",
      registeredCount);
  return JNI_TRUE;
}
