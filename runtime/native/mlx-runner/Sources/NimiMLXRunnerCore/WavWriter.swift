// Pure-Swift canonical PCM_16 RIFF/WAVE writer for Runtime-owned staging paths.

import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/// Writes canonical 44-byte RIFF/WAVE PCM_16 mono files matching Runtime's
/// speech WAV contract (`format == 1`, `bits == 16`, `RIFF chunkSize + 8 == fileSize`).
public enum WavWriter {
    public struct WriteResult: Sendable, Equatable {
        public let byteCount: Int
        public let sampleCount: Int
        public let durationMs: Int

        public init(byteCount: Int, sampleCount: Int, durationMs: Int) {
            self.byteCount = byteCount
            self.sampleCount = sampleCount
            self.durationMs = durationMs
        }
    }

    /// Encodes mono Float32 samples in [-1.0, 1.0] into a canonical 16-bit PCM WAV payload.
    public static func encodeMonoPCM16(samples: [Float], sampleRate: Int) throws -> Data {
        guard sampleRate > 0 else {
            throw RunnerFailure(.outputInvalid, "VoxCPM MLX audio sample rate must be positive")
        }
        guard !samples.isEmpty else {
            throw RunnerFailure(.outputInvalid, "VoxCPM MLX generation returned no audio")
        }
        let maxSamples = (Int(UInt32.max) - 36) / 2
        guard samples.count <= maxSamples else {
            throw RunnerFailure(.outputInvalid, "VoxCPM MLX audio exceeds WAV RIFF 32-bit size limit")
        }

        let dataBytes = UInt32(samples.count * 2)
        let riffChunkSize = UInt32(36) + dataBytes
        let channels: UInt16 = 1
        let bitsPerSample: UInt16 = 16
        let blockAlign: UInt16 = channels * (bitsPerSample / 8)
        let rate = UInt32(sampleRate)
        let byteRate = rate * UInt32(blockAlign)

        var output = Data()
        output.reserveCapacity(44 + Int(dataBytes))

        output.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendLittleEndian(riffChunkSize, to: &output)
        output.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"

        output.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        appendLittleEndian(UInt32(16), to: &output)         // PCM fmt chunk size
        appendLittleEndian(UInt16(1), to: &output)          // AudioFormat = 1 (PCM)
        appendLittleEndian(channels, to: &output)
        appendLittleEndian(rate, to: &output)
        appendLittleEndian(byteRate, to: &output)
        appendLittleEndian(blockAlign, to: &output)
        appendLittleEndian(bitsPerSample, to: &output)

        output.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendLittleEndian(dataBytes, to: &output)

        for sample in samples {
            guard sample.isFinite else {
                throw RunnerFailure(.outputInvalid, "VoxCPM MLX generation produced non-finite audio samples")
            }
            let clamped = max(-1.0 as Float, min(1.0 as Float, sample))
            let scaled = (clamped * 32767.0).rounded()
            let quantized = Int16(max(-32768.0, min(32767.0, Double(scaled))))
            appendLittleEndian(UInt16(bitPattern: quantized), to: &output)
        }

        return output
    }

    /// Atomically writes mono PCM_16 WAV to a verified, non-existing staging path.
    public static func writeMonoPCM16(
        samples: [Float],
        sampleRate: Int,
        to destinationURL: URL
    ) throws -> WriteResult {
        let wavData = try encodeMonoPCM16(samples: samples, sampleRate: sampleRate)
        let destPath = destinationURL.path
        let tempPath = destPath + ".tmp.\(getpid()).\(UUID().uuidString)"

        let fd = open(tempPath, O_CREAT | O_EXCL | O_WRONLY, mode_t(S_IRUSR | S_IWUSR))
        guard fd >= 0 else {
            throw RunnerFailure(.inferenceFailed, "VoxCPM MLX staging WAV temp creation failed")
        }

        var writtenOK = false
        defer {
            _ = close(fd)
            if !writtenOK {
                _ = unlink(tempPath)
            }
        }

        try wavData.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress else {
                throw RunnerFailure(.outputInvalid, "VoxCPM MLX WAV buffer is empty")
            }
            var offset = 0
            while offset < rawBuffer.count {
                let n = write(fd, base.advanced(by: offset), rawBuffer.count - offset)
                if n < 0 {
                    if errno == EINTR { continue }
                    throw RunnerFailure(.inferenceFailed, "VoxCPM MLX WAV write failed (errno=\(errno))")
                }
                if n == 0 {
                    throw RunnerFailure(.inferenceFailed, "VoxCPM MLX WAV write returned zero bytes")
                }
                offset += n
            }
        }

        // Refuse to overwrite an existing staging file (atomic link + unlink temp,
        // fallback-free because O_EXCL staging contract forbids collisions).
        guard link(tempPath, destPath) == 0 else {
            throw RunnerFailure(.inferenceFailed, "VoxCPM MLX staging WAV publish failed (errno=\(errno))")
        }
        _ = unlink(tempPath)
        writtenOK = true

        let durationMs = Int((Int64(samples.count) * 1000) / Int64(sampleRate))
        return WriteResult(
            byteCount: wavData.count,
            sampleCount: samples.count,
            durationMs: durationMs
        )
    }

    private static func appendLittleEndian<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
        var le = value.littleEndian
        withUnsafeBytes(of: &le) { bytes in
            data.append(contentsOf: bytes)
        }
    }
}
