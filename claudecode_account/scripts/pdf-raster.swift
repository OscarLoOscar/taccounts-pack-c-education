import Foundation
import PDFKit
import AppKit

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

var inputPath: String?
var outputDir: String?
var dpi = 220
var maxPages = 20
var index = 1
let args = CommandLine.arguments
while index < args.count {
  switch args[index] {
  case "--input":
    index += 1
    inputPath = index < args.count ? args[index] : nil
  case "--out-dir":
    index += 1
    outputDir = index < args.count ? args[index] : nil
  case "--dpi":
    index += 1
    dpi = index < args.count ? (Int(args[index]) ?? 220) : 220
  case "--max-pages":
    index += 1
    maxPages = index < args.count ? (Int(args[index]) ?? 20) : 20
  default:
    fail("Unknown argument: \(args[index])")
  }
  index += 1
}

guard let inputPath, let outputDir else {
  fail("Usage: pdf-raster --input <pdf> --out-dir <dir> [--dpi 220] [--max-pages 20]")
}
guard let document = PDFDocument(url: URL(fileURLWithPath: inputPath)) else {
  fail("Cannot open PDF: \(inputPath)")
}
try? FileManager.default.createDirectory(
  atPath: outputDir,
  withIntermediateDirectories: true
)
let pageCount = document.pageCount
let renderCount = min(pageCount, max(1, maxPages))
let scale = CGFloat(max(72, dpi)) / 72.0
var files: [String] = []

for pageIndex in 0..<renderCount {
  guard let page = document.page(at: pageIndex) else { continue }
  let bounds = page.bounds(for: .mediaBox)
  let width = max(1, Int(bounds.width * scale))
  let height = max(1, Int(bounds.height * scale))
  let image = page.thumbnail(
    of: NSSize(width: width, height: height),
    for: .mediaBox
  )
  guard let tiff = image.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff),
        let png = rep.representation(using: .png, properties: [:]) else {
    fail("Cannot render page \(pageIndex + 1)")
  }
  let file = (outputDir as NSString).appendingPathComponent(
    String(format: "page-%03d.png", pageIndex + 1)
  )
  guard (try? png.write(to: URL(fileURLWithPath: file))) != nil else {
    fail("Cannot write \(file)")
  }
  files.append(file)
}

let result: [String: Any] = [
  "pageCount": pageCount,
  "rendered": files.count,
  "dpi": dpi,
  "files": files,
]
let data = try! JSONSerialization.data(
  withJSONObject: result,
  options: [.prettyPrinted, .sortedKeys]
)
FileHandle.standardOutput.write(data)
