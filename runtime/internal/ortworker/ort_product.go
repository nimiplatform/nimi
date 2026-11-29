package ortworker

// These identify the upstream source. Developer ID signing changes the dylib bytes.
const (
	DarwinArchiveSHA256    = "aaab9b3af536b06ca27ab5e35e3d429c97457ce76cf298af103f687e8b9975c0" // pragma: allowlist secret -- public ONNX Runtime archive checksum
	DarwinRawLibrarySHA256 = "ff52828ce7c6dd1aea99a5e9f5da9e2786e3d03e467fbf8b6893a4b624334920" // pragma: allowlist secret -- public ONNX Runtime dylib checksum
)
