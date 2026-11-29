// macOS arm64 MLX Swift supervised stdio JSON-line runner (VoxCPM2 module).

import Darwin
import Foundation
@preconcurrency import MLX
import MLXAudioCore
import MLXAudioTTS
import NimiMLXRunnerCore

private struct CLIOptions: Sendable {
    let metallibPath: String?
    let workRoot: String?
    let oneShot: Bool
}

private struct ModelLoadingIdentity: Equatable, Sendable {
    let canonicalBundleDir: String
    let verifiedContentID: String
}

private struct SynthesisOutcome: Sendable {
    let audioPath: String
    let sampleRateHz: Int
    let sampleCount: Int
    let byteCount: Int
    let durationMs: Int
    let computeMs: Int
    let modelLoadMs: Int
    let modelReused: Bool
    let peakMemoryBytes: Int
    let activeMemoryBytes: Int
}

private actor VoxCPM2Worker {
    private var loadedIdentity: ModelLoadingIdentity?
    private var loadedModel: VoxCPM2Model?

    func synthesize(
        request: ValidatedSynthesizeRequest,
        workRoot: String
    ) async throws -> SynthesisOutcome {
        let bundleURL = try BundlePathValidator.validateVoxCPM2Bundle(
            bundleDir: request.bundleDir,
            declaredFiles: request.declaredFiles
        )
        let destinationURL = try BundlePathValidator.validateStagingOutputPath(
            outputPath: request.outputPath,
            workRoot: workRoot
        )
        let identity = ModelLoadingIdentity(
            canonicalBundleDir: bundleURL.path,
            verifiedContentID: request.verifiedContentID
        )

        let model: VoxCPM2Model
        let modelReused: Bool
        let modelLoadMs: Int
        if let existingIdentity = loadedIdentity, let existingModel = loadedModel {
            // Host owns worker replacement on loading-identity changes so two
            // 2B models are never resident simultaneously in unified memory.
            guard existingIdentity == identity else {
                throw RunnerFailure(
                    .loadFailed,
                    "VoxCPM MLX worker loading identity changed; restart worker for new model identity"
                )
            }
            model = existingModel
            modelReused = true
            modelLoadMs = 0
        } else {
            let loadStarted = CFAbsoluteTimeGetCurrent()
            let candidate: VoxCPM2Model
            do {
                candidate = try await Device.withDefaultDevice(.gpu) {
                    try await VoxCPM2Model.fromModelDirectory(bundleURL, hfToken: nil)
                }
            } catch let failure as RunnerFailure {
                throw failure
            } catch {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX offline model load failed: \(error)")
            }
            // VoxCPM2Model.fromModelDirectory logs and sets tokenizer = nil on failure;
            // fail closed so synthesis never proceeds without the verified tokenizer.
            guard candidate.tokenizer != nil else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX offline tokenizer load failed")
            }
            model = candidate
            loadedIdentity = identity
            loadedModel = candidate
            modelReused = false
            modelLoadMs = max(0, Int(((CFAbsoluteTimeGetCurrent() - loadStarted) * 1000.0).rounded()))
            logStderr("[mlx-runner] loaded voxcpm2 bundle=\(bundleURL.path) load_ms=\(modelLoadMs)")
        }

        let maxTokens = resolvedMaxTokens(
            requested: request.maxTokens,
            textUTF8Count: request.text.utf8.count,
            modelMaxLength: model.config.maxLength
        )
        let params = GenerateParameters(maxTokens: maxTokens, temperature: 1.0)

        let synthStarted = CFAbsoluteTimeGetCurrent()
        let audioArray: MaterializedArray
        do {
            audioArray = try await Device.withDefaultDevice(.gpu) {
                try await model.generate(
                    text: request.text,
                    voice: nil,
                    refAudio: nil,
                    refText: nil,
                    language: nil,
                    generationParameters: params
                )
            }
        } catch is CancellationError {
            throw RunnerFailure(.inferenceFailed, "VoxCPM MLX generation canceled")
        } catch let failure as RunnerFailure {
            throw failure
        } catch {
            throw RunnerFailure(.inferenceFailed, "VoxCPM MLX generation failed: \(error)")
        }
        let computeMs = max(0, Int(((CFAbsoluteTimeGetCurrent() - synthStarted) * 1000.0).rounded()))

        let samples = try extractMonoFloat32Samples(audioArray)
        let sampleRate = model.sampleRate
        guard sampleRate > 0 else {
            throw RunnerFailure(.outputInvalid, "VoxCPM MLX model reported invalid sample rate")
        }

        let wav = try WavWriter.writeMonoPCM16(
            samples: samples,
            sampleRate: sampleRate,
            to: destinationURL
        )
        let memSnapshot = Memory.snapshot()
        Memory.clearCache()

        return SynthesisOutcome(
            audioPath: destinationURL.path,
            sampleRateHz: sampleRate,
            sampleCount: wav.sampleCount,
            byteCount: wav.byteCount,
            durationMs: wav.durationMs,
            computeMs: computeMs,
            modelLoadMs: modelLoadMs,
            modelReused: modelReused,
            peakMemoryBytes: memSnapshot.peakMemory,
            activeMemoryBytes: memSnapshot.activeMemory
        )
    }

    private func resolvedMaxTokens(requested: Int?, textUTF8Count: Int, modelMaxLength: Int) -> Int {
        let ceiling = max(1, modelMaxLength)
        if let requested {
            return min(max(1, requested), ceiling)
        }
        // Conservative ceiling matching VoxCPM2's ~6.25 patches/s rate to prevent
        // runaway 4-bit stop-predictor loops while leaving ample headroom for speech.
        let estimated = max(textUTF8Count * 6 + 128, 256)
        return min(estimated, ceiling)
    }

    private func extractMonoFloat32Samples(_ audio: MaterializedArray) throws -> [Float] {
        var tensor: MLXArray = audio.dtype == .float32 ? audio : audio.asType(.float32)
        if tensor.ndim == 3 {
            guard tensor.dim(0) == 1 else {
                throw RunnerFailure(.outputInvalid, "VoxCPM MLX returned unexpected batch shape \(tensor.shape)")
            }
            tensor = tensor[0]
        }
        if tensor.ndim == 2 {
            if tensor.dim(0) == 1 || tensor.dim(1) == 1 {
                tensor = tensor.flattened()
            } else {
                throw RunnerFailure(.outputInvalid, "VoxCPM MLX returned multi-channel shape \(tensor.shape)")
            }
        }
        guard tensor.ndim == 1 else {
            throw RunnerFailure(.outputInvalid, "VoxCPM MLX returned invalid audio rank \(tensor.ndim)")
        }
        return tensor.asArray(Float.self)
    }
}

private enum LineReadResult {
    case line(Data)
    case lineTooLong
    case eof
}

private final class BoundedStdinReader {
    private let fd: Int32
    private let maxLineBytes: Int
    private var buffer = Data()
    private var eofReached = false

    init(fd: Int32, maxLineBytes: Int) {
        self.fd = fd
        self.maxLineBytes = maxLineBytes
    }

    func nextLine() -> LineReadResult {
        var chunk = [UInt8](repeating: 0, count: 8192)
        while true {
            if let newlineIdx = buffer.firstIndex(of: 0x0A) {
                let rawLine = buffer.prefix(upTo: newlineIdx)
                let nextStart = buffer.index(after: newlineIdx)
                buffer.removeSubrange(buffer.startIndex..<nextStart)
                if rawLine.count > maxLineBytes {
                    return .lineTooLong
                }
                var line = Data(rawLine)
                if line.last == 0x0D {
                    line.removeLast()
                }
                return .line(line)
            }
            if buffer.count > maxLineBytes {
                // Drain remainder of overlong line until newline or EOF.
                buffer.removeAll(keepingCapacity: true)
                drainUntilNewline(&chunk)
                return .lineTooLong
            }
            if eofReached {
                if buffer.isEmpty {
                    return .eof
                }
                var line = buffer
                buffer.removeAll(keepingCapacity: false)
                if line.last == 0x0D {
                    line.removeLast()
                }
                return .line(line)
            }

            let count = chunk.withUnsafeMutableBytes { ptr -> Int in
                guard let base = ptr.baseAddress else { return -1 }
                return read(fd, base, ptr.count)
            }
            if count < 0 {
                if errno == EINTR { continue }
                eofReached = true
                return .eof
            }
            if count == 0 {
                eofReached = true
                continue
            }
            buffer.append(contentsOf: chunk[0..<count])
        }
    }

    private func drainUntilNewline(_ chunk: inout [UInt8]) {
        while true {
            let count = chunk.withUnsafeMutableBytes { ptr -> Int in
                guard let base = ptr.baseAddress else { return -1 }
                return read(fd, base, ptr.count)
            }
            if count < 0 {
                if errno == EINTR { continue }
                eofReached = true
                return
            }
            if count == 0 {
                eofReached = true
                return
            }
            if let newlineOffset = chunk[0..<count].firstIndex(of: 0x0A) {
                let tailStart = newlineOffset + 1
                if tailStart < count {
                    buffer.append(contentsOf: chunk[tailStart..<count])
                }
                return
            }
        }
    }
}

private func writeAll(fd: Int32, data: Data) -> Bool {
    data.withUnsafeBytes { rawBuffer in
        guard let base = rawBuffer.baseAddress else { return true }
        var offset = 0
        while offset < rawBuffer.count {
            let n = write(fd, base.advanced(by: offset), rawBuffer.count - offset)
            if n < 0 {
                if errno == EINTR { continue }
                return false
            }
            if n == 0 { return false }
            offset += n
        }
        return true
    }
}

private func logStderr(_ message: String) {
    var line = message
    if !line.hasSuffix("\n") {
        line.append("\n")
    }
    line.withCString { ptr in
        _ = fputs(ptr, stderr)
    }
    fflush(stderr)
}

private func parseCLIOptions(_ arguments: [String]) throws -> CLIOptions {
    var metallibPath: String?
    var workRoot: String?
    var oneShot = false

    var index = 1
    while index < arguments.count {
        let arg = arguments[index]
        switch arg {
        case "--metallib":
            index += 1
            guard index < arguments.count else {
                throw RunnerFailure(.inputInvalid, "missing value for --metallib")
            }
            metallibPath = arguments[index]
        case "--work-root":
            index += 1
            guard index < arguments.count else {
                throw RunnerFailure(.inputInvalid, "missing value for --work-root")
            }
            workRoot = arguments[index]
        case "--one-shot":
            oneShot = true
        default:
            throw RunnerFailure(.inputInvalid, "unsupported CLI argument: \(arg)")
        }
        index += 1
    }

    return CLIOptions(
        metallibPath: metallibPath,
        workRoot: workRoot,
        oneShot: oneShot
    )
}

private func resolveMetallibURL(explicitPath: String?) throws -> URL? {
    let envPath = ProcessInfo.processInfo.environment[MLXRunnerConstants.metallibPathEnv]?
        .trimmingCharacters(in: .whitespacesAndNewlines)
    let chosen = explicitPath?.trimmingCharacters(in: .whitespacesAndNewlines)
        ?? (envPath?.isEmpty == false ? envPath : nil)
    if let chosen {
        return try BundlePathValidator.validateRegularNonSymlinkFile(chosen, label: "MLX metallib")
    }

    // Source-development fallback: sibling mlx.metallib or default.metallib next to executable.
    if let executablePath = BundlePathValidator.canonicalRealPath(CommandLine.arguments[0]) {
        let dir = URL(fileURLWithPath: executablePath).deletingLastPathComponent()
        for name in ["mlx.metallib", "default.metallib"] {
            let candidate = dir.appendingPathComponent(name).path
            if BundlePathValidator.isNonSymlinkRegularFile(candidate) {
                return URL(fileURLWithPath: candidate)
            }
        }
    }
    return nil
}

@main
enum RunnerApp {
    static func main() async {
        // Ignore SIGPIPE so parent disconnect terminates cleanly without signal crash.
        signal(SIGPIPE, SIG_IGN)

        // Isolate the bounded JSON-line protocol on a dedicated FD duplicated
        // from stdout, then divert STDOUT_FILENO -> STDERR_FILENO so upstream
        // Swift/C++ `print(...)` diagnostics can never pollute the wire stream.
        let protocolFD = dup(STDOUT_FILENO)
        guard protocolFD >= 0, dup2(STDERR_FILENO, STDOUT_FILENO) >= 0 else {
            logStderr("[mlx-runner] failed to isolate protocol stdout descriptor")
            exit(1)
        }
        defer { _ = close(protocolFD) }

        let options: CLIOptions
        do {
            options = try parseCLIOptions(CommandLine.arguments)
        } catch let failure as RunnerFailure {
            logStderr("[mlx-runner] startup error: \(failure.detail)")
            exit(2)
        } catch {
            logStderr("[mlx-runner] startup error: \(error)")
            exit(2)
        }

        let metallibURL: URL?
        do {
            metallibURL = try resolveMetallibURL(explicitPath: options.metallibPath)
            if let metallibURL {
                GPU.metallib = metallibURL
                logStderr("[mlx-runner] configured metallib=\(metallibURL.path)")
            }
        } catch let failure as RunnerFailure {
            logStderr("[mlx-runner] metallib validation failed: \(failure.detail)")
            exit(2)
        } catch {
            logStderr("[mlx-runner] metallib validation failed: \(error)")
            exit(2)
        }

        let deviceInfo = GPU.deviceInfo()
        guard deviceInfo.maxBufferSize > 0, deviceInfo.architecture != "Unknown" else {
            logStderr("[mlx-runner] Apple Metal GPU is unavailable")
            exit(3)
        }
        Memory.cacheLimit = 256 * 1024 * 1024

        let configuredWorkRoot = options.workRoot?.trimmingCharacters(in: .whitespacesAndNewlines)
            ?? ProcessInfo.processInfo.environment[MLXRunnerConstants.workRootEnv]?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            ?? ""
        let defaultOutputPath = ProcessInfo.processInfo.environment[MLXRunnerConstants.outputPathEnv]

        let worker = VoxCPM2Worker()
        let reader = BoundedStdinReader(
            fd: STDIN_FILENO,
            maxLineBytes: MLXRunnerConstants.maxRequestLineBytes
        )

        func emit(_ payload: [String: Any]) -> Bool {
            guard let data = try? RunnerProtocol.encodeResponseLine(payload) else {
                logStderr("[mlx-runner] failed to serialize JSON response")
                return false
            }
            return writeAll(fd: protocolFD, data: data)
        }

        while true {
            let lineData: Data
            switch reader.nextLine() {
            case .eof:
                exit(0)
            case .lineTooLong:
                _ = emit(RunnerProtocol.errorPayload(
                    requestID: "",
                    failure: RunnerFailure(.inputInvalid, "request line exceeds bounded stdio limit")
                ))
                exit(1)
            case .line(let data):
                if data.isEmpty {
                    continue
                }
                lineData = data
            }

            let request: RunnerRequest
            do {
                request = try RunnerProtocol.parseRequest(
                    lineData: lineData,
                    defaultOutputPath: defaultOutputPath
                )
            } catch let failure as RunnerFailure {
                let reqID = RunnerProtocol.extractRequestID(from: lineData)
                if !emit(RunnerProtocol.errorPayload(requestID: reqID, failure: failure)) {
                    exit(1)
                }
                if options.oneShot { exit(1) }
                continue
            } catch {
                let reqID = RunnerProtocol.extractRequestID(from: lineData)
                if !emit(RunnerProtocol.errorPayload(
                    requestID: reqID,
                    failure: RunnerFailure(.inputInvalid, "\(error)")
                )) {
                    exit(1)
                }
                if options.oneShot { exit(1) }
                continue
            }

            switch request {
            case .shutdown(let requestID):
                _ = emit([
                    "ok": true,
                    "request_id": requestID,
                    "protocol": MLXRunnerConstants.protocolVersion,
                    "status": "shutting_down",
                ])
                exit(0)

            case .preflight(let requestID):
                var payload: [String: Any] = [
                    "ok": true,
                    "request_id": requestID,
                    "protocol": MLXRunnerConstants.protocolVersion,
                    "driver_family": MLXRunnerConstants.driverFamily,
                    "driver_backend": MLXRunnerConstants.driverBackend,
                    "mlx_audio_swift_version": MLXRunnerConstants.mlxAudioSwiftVersion,
                    "mlx_swift_version": MLXRunnerConstants.mlxSwiftVersion,
                    "supported_modules": [MLXRunnerConstants.modelModuleVoxCPM2],
                    "supports": ["audio.synthesize"],
                    "metal_architecture": deviceInfo.architecture,
                    "memory_size_bytes": deviceInfo.memorySize,
                    "max_recommended_working_set_bytes": deviceInfo.maxRecommendedWorkingSetSize,
                ]
                if let metallibURL {
                    payload["metallib_path"] = metallibURL.path
                }
                if !emit(payload) {
                    exit(1)
                }
                if options.oneShot { exit(0) }

            case .synthesize(let synthRequest):
                do {
                    let outcome = try await worker.synthesize(
                        request: synthRequest,
                        workRoot: configuredWorkRoot
                    )
                    let payload: [String: Any] = [
                        "ok": true,
                        "request_id": synthRequest.requestID,
                        "protocol": MLXRunnerConstants.protocolVersion,
                        "audio_path": outcome.audioPath,
                        "content_type": "audio/wav",
                        "sample_rate_hz": outcome.sampleRateHz,
                        "sample_count": outcome.sampleCount,
                        "byte_count": outcome.byteCount,
                        "duration_ms": outcome.durationMs,
                        "compute_ms": outcome.computeMs,
                        "model_load_ms": outcome.modelLoadMs,
                        "model_reused": outcome.modelReused,
                        "peak_memory_bytes": outcome.peakMemoryBytes,
                        "active_memory_bytes": outcome.activeMemoryBytes,
                    ]
                    if !emit(payload) {
                        exit(1)
                    }
                    if options.oneShot { exit(0) }
                } catch let failure as RunnerFailure {
                    logStderr("[mlx-runner] synthesize error (\(failure.reasonCode.rawValue)): \(failure.detail)")
                    if !emit(RunnerProtocol.errorPayload(requestID: synthRequest.requestID, failure: failure)) {
                        exit(1)
                    }
                    if options.oneShot { exit(1) }
                } catch {
                    logStderr("[mlx-runner] unexpected synthesize error: \(error)")
                    if !emit(RunnerProtocol.errorPayload(
                        requestID: synthRequest.requestID,
                        failure: RunnerFailure(.inferenceFailed, "\(error)")
                    )) {
                        exit(1)
                    }
                    if options.oneShot { exit(1) }
                }
            }
        }
    }
}
