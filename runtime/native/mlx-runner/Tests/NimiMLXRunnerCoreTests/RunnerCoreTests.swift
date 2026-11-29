import Foundation
import Testing
@testable import NimiMLXRunnerCore

@Suite("NimiMLXRunnerCore")
struct RunnerCoreTests {
    private func jsonData(_ object: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [])
    }

    private func validSynthesizePayload(outputPath: String = "/tmp/work/out.wav") -> [String: Any] {
        [
            "protocol": MLXRunnerConstants.protocolVersion,
            "request_id": "req-1",
            "operation": "audio.synthesize",
            "driver": "voxcpm",
            "model_module": "voxcpm2",
            "bundle_dir": "/tmp/bundle",
            "verified_content_id": "sha256:abc",
            "declared_files": [
                "config.json",
                "model.safetensors",
                "special_tokens_map.json",
                "tokenizer.json",
                "tokenizer_config.json",
            ],
            "output_path": outputPath,
            "input": "Hello 2026 from Nimi.",
            "voice": "default",
            "audio_format": "wav",
        ]
    }

    @Test func parsesPreflightAndShutdown() throws {
        let preflight = try RunnerProtocol.parseRequest(lineData: try jsonData([
            "protocol": MLXRunnerConstants.protocolVersion,
            "request_id": "p1",
            "operation": "driver.preflight",
        ]))
        #expect(preflight == .preflight(requestID: "p1"))

        let shutdown = try RunnerProtocol.parseRequest(lineData: try jsonData([
            "protocol": MLXRunnerConstants.protocolVersion,
            "request_id": "s1",
            "operation": "worker.shutdown",
        ]))
        #expect(shutdown == .shutdown(requestID: "s1"))
    }

    @Test func rejectsIndependentVoiceReferencesAndUnsupportedOptions() throws {
        let unsupportedCases: [(String, Any)] = [
            ("identity_audio_base64", "UklGRg=="),
            ("performance_audio_base64", "UklGRg=="),
            ("performance_text", "reference transcript"),
            ("voice", "custom_speaker"),
            ("audio_format", "mp3"),
            ("language", "en"),
            ("emotion", "happy"),
            ("sample_rate_hz", 24000),
            ("speed", 1.2),
            ("pitch", 0.5),
            ("volume", 0.8),
            ("timing_mode", "word"),
            ("voice_render_hints", ["style": "calm"]),
            ("extensions", ["extra": true]),
            ("unknown_option", "rejected"),
        ]

        for (key, value) in unsupportedCases {
            var payload = validSynthesizePayload()
            payload[key] = value
            let error = #expect(throws: RunnerFailure.self) {
                _ = try RunnerProtocol.parseRequest(lineData: try jsonData(payload))
            }
            #expect(error?.reasonCode == .mediaOptionUnsupported)
        }
    }

    @Test func validatesBundleDirectoryAndRejectsForbiddenOrTraversalFiles() throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("nimi-mlx-bundle-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        try Data(#"{"architecture":"voxcpm2"}"#.utf8).write(to: tempRoot.appendingPathComponent("config.json"))
        try Data("{}".utf8).write(to: tempRoot.appendingPathComponent("tokenizer.json"))
        try Data("{}".utf8).write(to: tempRoot.appendingPathComponent("tokenizer_config.json"))
        try Data("weights".utf8).write(to: tempRoot.appendingPathComponent("model.safetensors"))

        let declared = ["config.json", "tokenizer.json", "tokenizer_config.json", "model.safetensors"]
        let resolved = try BundlePathValidator.validateVoxCPM2Bundle(
            bundleDir: tempRoot.path,
            declaredFiles: declared
        )
        #expect(!resolved.path.isEmpty)

        try Data("bad".utf8).write(to: tempRoot.appendingPathComponent("audiovae.pth"))
        let forbiddenErr = #expect(throws: RunnerFailure.self) {
            _ = try BundlePathValidator.validateVoxCPM2Bundle(
                bundleDir: tempRoot.path,
                declaredFiles: declared + ["audiovae.pth"]
            )
        }
        #expect(forbiddenErr?.reasonCode == .loadFailed)

        let traversalErr = #expect(throws: RunnerFailure.self) {
            _ = try BundlePathValidator.validateVoxCPM2Bundle(
                bundleDir: tempRoot.path,
                declaredFiles: declared + ["../escape.bin"]
            )
        }
        #expect(traversalErr?.reasonCode == .loadFailed)
    }

    @Test func writesCanonicalPCM16RIFFWaveMatchingRuntimeContract() throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("nimi-mlx-wav-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let targetURL = try BundlePathValidator.validateStagingOutputPath(
            outputPath: tempRoot.appendingPathComponent("sample.wav").path,
            workRoot: tempRoot.path
        )
        let samples: [Float] = [0.0, 0.5, -0.5, 1.0, -1.0]
        let result = try WavWriter.writeMonoPCM16(samples: samples, sampleRate: 48_000, to: targetURL)
        #expect(result.sampleCount == 5)
        #expect(result.byteCount == 44 + 10)

        let bytes = try Data(contentsOf: targetURL)
        #expect(bytes.count == 54)
        #expect(String(data: bytes[0..<4], encoding: .ascii) == "RIFF")
        #expect(String(data: bytes[8..<12], encoding: .ascii) == "WAVE")
        #expect(String(data: bytes[12..<16], encoding: .ascii) == "fmt ")
        #expect(String(data: bytes[36..<40], encoding: .ascii) == "data")

        let riffSize = bytes.subdata(in: 4..<8).withUnsafeBytes { $0.load(as: UInt32.self).littleEndian }
        #expect(Int(riffSize) + 8 == bytes.count)
        let audioFormat = bytes.subdata(in: 20..<22).withUnsafeBytes { $0.load(as: UInt16.self).littleEndian }
        let channels = bytes.subdata(in: 22..<24).withUnsafeBytes { $0.load(as: UInt16.self).littleEndian }
        let sampleRate = bytes.subdata(in: 24..<28).withUnsafeBytes { $0.load(as: UInt32.self).littleEndian }
        let bitsPerSample = bytes.subdata(in: 34..<36).withUnsafeBytes { $0.load(as: UInt16.self).littleEndian }
        #expect(audioFormat == 1)
        #expect(channels == 1)
        #expect(sampleRate == 48_000)
        #expect(bitsPerSample == 16)

        // Existing output file must be rejected on reuse.
        let existsErr = #expect(throws: RunnerFailure.self) {
            _ = try BundlePathValidator.validateStagingOutputPath(
                outputPath: targetURL.path,
                workRoot: tempRoot.path
            )
        }
        #expect(existsErr?.reasonCode == .inputInvalid)

        // Non-finite samples must fail closed.
        let nanErr = #expect(throws: RunnerFailure.self) {
            _ = try WavWriter.encodeMonoPCM16(samples: [0.0, .nan], sampleRate: 48_000)
        }
        #expect(nanErr?.reasonCode == .outputInvalid)
    }

    @Test func requiresExplicitNonSymlinkMetallibPath() throws {
        let missingErr = #expect(throws: RunnerFailure.self) {
            _ = try BundlePathValidator.resolveRequiredMetallibURL(explicitPath: nil, environment: [:])
        }
        #expect(missingErr?.reasonCode == .loadFailed)

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("nimi-mlx-metallib-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let metallib = tempRoot.appendingPathComponent("mlx.metallib")
        try Data("MTLB".utf8).write(to: metallib)

        let viaCLI = try BundlePathValidator.resolveRequiredMetallibURL(
            explicitPath: metallib.path,
            environment: [:]
        )
        #expect(viaCLI.lastPathComponent == "mlx.metallib")

        let viaEnv = try BundlePathValidator.resolveRequiredMetallibURL(
            explicitPath: nil,
            environment: [MLXRunnerConstants.metallibPathEnv: metallib.path]
        )
        #expect(viaEnv.path == viaCLI.path)
    }
}
