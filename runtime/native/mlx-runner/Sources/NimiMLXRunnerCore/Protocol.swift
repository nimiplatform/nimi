// Bounded stdio JSON-line protocol and strict request/bundle validation for nimi-mlx-runner.

import Foundation
#if canImport(CoreFoundation)
import CoreFoundation
#endif
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

public enum MLXRunnerConstants {
    public static let protocolVersion = "nimi-mlx-runner/1"
    public static let driverFamily = "voxcpm"
    public static let driverBackend = "mlx-swift"
    public static let modelModuleVoxCPM2 = "voxcpm2"
    public static let mlxAudioSwiftVersion = "0.2.1"
    public static let mlxSwiftVersion = "0.33.0"
    public static let workRootEnv = "NIMI_RUNTIME_SPEECH_DRIVER_WORK_ROOT"
    public static let outputPathEnv = "NIMI_RUNTIME_SPEECH_DRIVER_OUTPUT_PATH"
    public static let metallibPathEnv = "NIMI_RUNTIME_MLX_METALLIB_PATH"
    public static let maxRequestLineBytes = 1 * 1024 * 1024
    public static let maxTextUTF8Bytes = 64 * 1024

    public static let requiredVoxCPM2Files: [String] = [
        "config.json",
        "tokenizer.json",
        "tokenizer_config.json",
    ]
    public static let forbiddenVoxCPM2MLXFiles: Set<String> = [
        "audiovae.safetensors",
        "audiovae.pth",
        "tokenization_voxcpm2.py",
    ]
}

public enum RunnerReasonCode: String, Sendable {
    case inputInvalid = "AI_INPUT_INVALID"
    case mediaOptionUnsupported = "AI_MEDIA_OPTION_UNSUPPORTED"
    case loadFailed = "AI_LOCAL_EXECUTION_LOAD_FAILED"
    case inferenceFailed = "AI_LOCAL_EXECUTION_INFERENCE_FAILED"
    case outputInvalid = "AI_OUTPUT_INVALID"
}

public struct RunnerFailure: Error, LocalizedError, Sendable, Equatable {
    public let reasonCode: RunnerReasonCode
    public let detail: String

    public init(_ reasonCode: RunnerReasonCode, _ detail: String) {
        self.reasonCode = reasonCode
        self.detail = detail
    }

    public var errorDescription: String? { detail }
}

public struct ValidatedSynthesizeRequest: Sendable, Equatable {
    public let requestID: String
    public let text: String
    public let bundleDir: String
    public let verifiedContentID: String
    public let declaredFiles: [String]
    public let outputPath: String
    public let maxTokens: Int?

    public init(
        requestID: String,
        text: String,
        bundleDir: String,
        verifiedContentID: String,
        declaredFiles: [String],
        outputPath: String,
        maxTokens: Int?
    ) {
        self.requestID = requestID
        self.text = text
        self.bundleDir = bundleDir
        self.verifiedContentID = verifiedContentID
        self.declaredFiles = declaredFiles
        self.outputPath = outputPath
        self.maxTokens = maxTokens
    }
}

public enum RunnerRequest: Sendable, Equatable {
    case preflight(requestID: String)
    case synthesize(ValidatedSynthesizeRequest)
    case shutdown(requestID: String)
}

public enum RunnerProtocol {
    private static let allowedRequestKeys: Set<String> = [
        "protocol",
        "request_id",
        "operation",
        "driver",
        "model_module",
        "bundle_dir",
        "verified_content_id",
        "declared_files",
        "output_path",
        "input",
        "voice",
        "audio_format",
        "max_tokens",
        "language",
        "emotion",
        "sample_rate_hz",
        "speed",
        "pitch",
        "volume",
        "timing_mode",
        "voice_render_hints",
        "identity_audio_base64",
        "performance_audio_base64",
        "performance_text",
        "extensions",
    ]

    public static func parseRequest(
        lineData: Data,
        defaultOutputPath: String? = nil
    ) throws -> RunnerRequest {
        guard !lineData.isEmpty else {
            throw RunnerFailure(.inputInvalid, "request payload is empty")
        }
        guard lineData.count <= MLXRunnerConstants.maxRequestLineBytes else {
            throw RunnerFailure(.inputInvalid, "request payload exceeds private JSON-line bound")
        }

        let raw: Any
        do {
            raw = try JSONSerialization.jsonObject(with: lineData, options: [])
        } catch {
            throw RunnerFailure(.inputInvalid, "request payload must be valid JSON")
        }
        guard let object = raw as? [String: Any] else {
            throw RunnerFailure(.inputInvalid, "request payload must be a JSON object")
        }

        let unknownKeys = Set(object.keys).subtracting(allowedRequestKeys)
        if !unknownKeys.isEmpty {
            let sorted = unknownKeys.sorted().joined(separator: ", ")
            throw RunnerFailure(.mediaOptionUnsupported, "unsupported VoxCPM MLX request fields: \(sorted)")
        }

        let proto = try optionalString(object, key: "protocol")
        guard proto == MLXRunnerConstants.protocolVersion else {
            throw RunnerFailure(.inputInvalid, "unsupported MLX runner protocol: \(proto)")
        }

        let requestID = try optionalString(object, key: "request_id")
        let operation = try requireNonEmptyString(object, key: "operation")

        switch operation {
        case "driver.preflight":
            return .preflight(requestID: requestID)
        case "worker.shutdown":
            return .shutdown(requestID: requestID)
        case "audio.synthesize":
            let validated = try validateSynthesizeRequest(
                object,
                requestID: requestID,
                defaultOutputPath: defaultOutputPath
            )
            return .synthesize(validated)
        default:
            throw RunnerFailure(.inputInvalid, "unsupported VoxCPM MLX operation: \(operation)")
        }
    }

    private static func validateSynthesizeRequest(
        _ object: [String: Any],
        requestID: String,
        defaultOutputPath: String?
    ) throws -> ValidatedSynthesizeRequest {
        let driver = try optionalString(object, key: "driver")
        guard driver == MLXRunnerConstants.driverFamily else {
            throw RunnerFailure(.inputInvalid, "VoxCPM MLX Driver family mismatch")
        }

        let modelModule = try optionalString(object, key: "model_module")
        if !modelModule.isEmpty && modelModule != MLXRunnerConstants.modelModuleVoxCPM2 {
            throw RunnerFailure(.loadFailed, "unsupported MLX model module: \(modelModule)")
        }

        let text = try requireNonEmptyString(object, key: "input")
        guard text.utf8.count <= MLXRunnerConstants.maxTextUTF8Bytes else {
            throw RunnerFailure(.inputInvalid, "VoxCPM synthesis text exceeds input bound")
        }

        // Strict parity with voxcpm_mlx_driver.py and rule.nimi.runtime.local-compute.r110:
        // independent speech references and unsupported synthesis options must fail closed.
        for key in ["identity_audio_base64", "performance_audio_base64", "performance_text"] {
            if isPresentNonNull(object, key: key) {
                throw RunnerFailure(
                    .mediaOptionUnsupported,
                    "independent speech references are not admitted on this MLX backend"
                )
            }
        }

        let voice = try optionalString(object, key: "voice")
        if !voice.isEmpty && voice != "default" {
            throw RunnerFailure(
                .mediaOptionUnsupported,
                "VoxCPM first release supports only the default synthesis voice"
            )
        }

        let audioFormat = try optionalString(object, key: "audio_format").lowercased()
        if !audioFormat.isEmpty && audioFormat != "wav" && audioFormat != "wave" {
            throw RunnerFailure(.mediaOptionUnsupported, "VoxCPM supports only WAV output")
        }

        for key in ["language", "emotion"] {
            if !(try optionalString(object, key: key)).isEmpty {
                throw RunnerFailure(.mediaOptionUnsupported, "VoxCPM synthesis option is unsupported: \(key)")
            }
        }

        for key in ["sample_rate_hz", "speed", "pitch", "volume", "voice_render_hints"] {
            if isPresentNonNull(object, key: key) {
                throw RunnerFailure(.mediaOptionUnsupported, "VoxCPM synthesis option is unsupported: \(key)")
            }
        }

        let timingMode = try optionalString(object, key: "timing_mode").lowercased()
        if !timingMode.isEmpty && timingMode != "none" && timingMode != "unspecified" {
            throw RunnerFailure(.mediaOptionUnsupported, "VoxCPM synthesis option is unsupported: timing_mode")
        }

        if let extensions = object["extensions"], !(extensions is NSNull) {
            guard let extDict = extensions as? [String: Any], extDict.isEmpty else {
                throw RunnerFailure(.mediaOptionUnsupported, "VoxCPM synthesis extensions are unsupported")
            }
        }

        var maxTokens: Int?
        if let rawMaxTokens = object["max_tokens"], !(rawMaxTokens is NSNull) {
            guard let number = rawMaxTokens as? NSNumber,
                  CFGetTypeID(number) != CFBooleanGetTypeID(),
                  floor(number.doubleValue) == number.doubleValue
            else {
                throw RunnerFailure(.inputInvalid, "max_tokens must be a positive integer")
            }
            let value = number.intValue
            guard value > 0 else {
                throw RunnerFailure(.inputInvalid, "max_tokens must be a positive integer")
            }
            maxTokens = value
        }

        let bundleDir = try requireNonEmptyString(object, key: "bundle_dir")
        let verifiedContentID = try optionalString(object, key: "verified_content_id")

        guard let rawDeclared = object["declared_files"] as? [Any], !rawDeclared.isEmpty else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle has no declared files")
        }
        var declaredFiles: [String] = []
        declaredFiles.reserveCapacity(rawDeclared.count)
        for item in rawDeclared {
            guard let name = item as? String else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle declares an invalid file")
            }
            declaredFiles.append(name)
        }

        let explicitOutputPath = try optionalString(object, key: "output_path")
        let resolvedOutputPath = explicitOutputPath.isEmpty
            ? (defaultOutputPath?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
            : explicitOutputPath
        guard !resolvedOutputPath.isEmpty else {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output path is required")
        }

        return ValidatedSynthesizeRequest(
            requestID: requestID,
            text: text,
            bundleDir: bundleDir,
            verifiedContentID: verifiedContentID,
            declaredFiles: declaredFiles,
            outputPath: resolvedOutputPath,
            maxTokens: maxTokens
        )
    }

    public static func extractRequestID(from lineData: Data) -> String {
        guard let object = try? JSONSerialization.jsonObject(with: lineData, options: []) as? [String: Any],
              let id = object["request_id"] as? String
        else {
            return ""
        }
        return id.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func encodeResponseLine(_ payload: [String: Any]) throws -> Data {
        var data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        data.append(0x0A)
        return data
    }

    public static func errorPayload(requestID: String, failure: RunnerFailure) -> [String: Any] {
        [
            "ok": false,
            "request_id": requestID,
            "protocol": MLXRunnerConstants.protocolVersion,
            "reason_code": failure.reasonCode.rawValue,
            "detail": failure.detail,
        ]
    }

    private static func isPresentNonNull(_ object: [String: Any], key: String) -> Bool {
        guard let value = object[key] else { return false }
        return !(value is NSNull)
    }

    private static func optionalString(_ object: [String: Any], key: String) throws -> String {
        guard let raw = object[key], !(raw is NSNull) else {
            return ""
        }
        guard let text = raw as? String else {
            throw RunnerFailure(.inputInvalid, "field \(key) must be a string")
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func requireNonEmptyString(_ object: [String: Any], key: String) throws -> String {
        let value = try optionalString(object, key: key)
        guard !value.isEmpty else {
            throw RunnerFailure(.inputInvalid, "missing required field: \(key)")
        }
        return value
    }
}

public enum BundlePathValidator {
    /// Validates a captured ModelAsset bundle directory strictly offline without
    /// following symlinks or accepting forbidden Python/PyTorch payload files.
    public static func validateVoxCPM2Bundle(
        bundleDir: String,
        declaredFiles: [String]
    ) throws -> URL {
        guard bundleDir.hasPrefix("/"), !bundleDir.contains("\0") else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle_dir is unavailable")
        }
        guard isNonSymlinkDirectory(bundleDir) else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle_dir is unavailable")
        }
        guard let canonicalBundle = canonicalRealPath(bundleDir) else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle_dir cannot be resolved")
        }
        guard !declaredFiles.isEmpty else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle has no declared files")
        }

        var seen = Set<String>()
        var hasSafetensors = false
        for rawItem in declaredFiles {
            let trimmed = rawItem.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty,
                  trimmed == rawItem,
                  !trimmed.hasPrefix("/"),
                  !trimmed.contains("\\"),
                  !trimmed.contains("\0")
            else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle declares an invalid file")
            }
            let components = trimmed.split(separator: "/", omittingEmptySubsequences: false)
            guard !components.isEmpty,
                  !components.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
            else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle declares an invalid file")
            }
            guard seen.insert(trimmed).inserted else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle declares duplicate file: \(trimmed)")
            }
            let baseName = String(components.last!)
            if MLXRunnerConstants.forbiddenVoxCPM2MLXFiles.contains(baseName)
                || MLXRunnerConstants.forbiddenVoxCPM2MLXFiles.contains(trimmed)
            {
                throw RunnerFailure(
                    .loadFailed,
                    "VoxCPM MLX managed bundle declares forbidden payload file: \(trimmed)"
                )
            }
            if trimmed.lowercased().hasSuffix(".safetensors") {
                hasSafetensors = true
            }

            let candidatePath = canonicalBundle + "/" + trimmed
            guard isNonSymlinkRegularFile(candidatePath) else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle file is unavailable: \(trimmed)")
            }
            guard let resolvedFile = canonicalRealPath(candidatePath),
                  resolvedFile.hasPrefix(canonicalBundle + "/")
            else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle file escaped bundle root: \(trimmed)")
            }
        }

        for required in MLXRunnerConstants.requiredVoxCPM2Files {
            guard seen.contains(required) else {
                throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle is missing required file: \(required)")
            }
        }
        guard hasSafetensors else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX managed bundle declares no safetensors weights")
        }

        let configURL = URL(fileURLWithPath: canonicalBundle).appendingPathComponent("config.json")
        let configData: Data
        do {
            configData = try Data(contentsOf: configURL)
        } catch {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX config.json cannot be read")
        }
        guard let configObject = try? JSONSerialization.jsonObject(with: configData) as? [String: Any],
              let architecture = configObject["architecture"] as? String,
              architecture == "voxcpm2"
        else {
            throw RunnerFailure(.loadFailed, "VoxCPM MLX config.json architecture must be voxcpm2")
        }

        return URL(fileURLWithPath: canonicalBundle, isDirectory: true)
    }

    /// Validates that `outputPath` is a non-existing `.wav` staging file inside
    /// the Runtime-owned non-symlink `workRoot` directory.
    public static func validateStagingOutputPath(
        outputPath: String,
        workRoot: String
    ) throws -> URL {
        guard workRoot.hasPrefix("/"), !workRoot.contains("\0"), isNonSymlinkDirectory(workRoot),
              let canonicalRoot = canonicalRealPath(workRoot)
        else {
            throw RunnerFailure(.loadFailed, "Runtime-owned speech driver work root is unavailable")
        }
        guard outputPath.hasPrefix("/"),
              !outputPath.contains("\0"),
              outputPath.lowercased().hasSuffix(".wav")
        else {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output path is invalid")
        }

        var st = stat()
        if lstat(outputPath, &st) == 0 {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output path already exists")
        }
        if errno != ENOENT {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output path is invalid")
        }

        let outputURL = URL(fileURLWithPath: outputPath)
        let parentPath = outputURL.deletingLastPathComponent().path
        let fileName = outputURL.lastPathComponent
        guard !fileName.isEmpty, fileName != ".", fileName != "..",
              isNonSymlinkDirectory(parentPath),
              let canonicalParent = canonicalRealPath(parentPath)
        else {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output directory is unavailable")
        }
        guard canonicalParent == canonicalRoot || canonicalParent.hasPrefix(canonicalRoot + "/") else {
            throw RunnerFailure(.inputInvalid, "Runtime-owned speech output path escaped work root")
        }

        return URL(fileURLWithPath: canonicalParent, isDirectory: true)
            .appendingPathComponent(fileName)
    }

    public static func validateRegularNonSymlinkFile(_ path: String, label: String) throws -> URL {
        guard path.hasPrefix("/"), !path.contains("\0"), isNonSymlinkRegularFile(path),
              let canonical = canonicalRealPath(path)
        else {
            throw RunnerFailure(.loadFailed, "\(label) is unavailable or not a regular non-symlink file")
        }
        return URL(fileURLWithPath: canonical)
    }

    /// Requires an explicit MLX metallib path (via CLI `--metallib` or
    /// `NIMI_RUNTIME_MLX_METALLIB_PATH`) and fails closed instead of falling
    /// back to sibling files or ambient MLX shader discovery.
    public static func resolveRequiredMetallibURL(
        explicitPath: String?,
        environment: [String: String]
    ) throws -> URL {
        let cliCandidate = explicitPath?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let envCandidate = environment[MLXRunnerConstants.metallibPathEnv]?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let chosen = !cliCandidate.isEmpty ? cliCandidate : envCandidate
        guard !chosen.isEmpty else {
            throw RunnerFailure(
                .loadFailed,
                "explicit MLX metallib path is required (--metallib or \(MLXRunnerConstants.metallibPathEnv))"
            )
        }
        return try validateRegularNonSymlinkFile(chosen, label: "MLX metallib")
    }

    public static func isNonSymlinkDirectory(_ path: String) -> Bool {
        var st = stat()
        guard lstat(path, &st) == 0 else { return false }
        return (st.st_mode & S_IFMT) == S_IFDIR
    }

    public static func isNonSymlinkRegularFile(_ path: String) -> Bool {
        var st = stat()
        guard lstat(path, &st) == 0 else { return false }
        return (st.st_mode & S_IFMT) == S_IFREG
    }

    public static func canonicalRealPath(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }
}
