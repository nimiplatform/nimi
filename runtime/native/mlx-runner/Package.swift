// swift-tools-version: 6.3
// Runtime-private supervised Apple Silicon MLX runner package (VoxCPM2).

import PackageDescription

let package = Package(
    name: "NimiMLXRunner",
    platforms: [
        .macOS(.v26),
    ],
    products: [
        .library(
            name: "NimiMLXRunnerCore",
            targets: ["NimiMLXRunnerCore"]
        ),
        .executable(
            name: "nimi-mlx-runner",
            targets: ["nimi-mlx-runner"]
        ),
    ],
    dependencies: [
        // Pinned to exact tag v0.2.1 (commit ff174ab2e961aa7516dedecf273be54c24b6426d).
        .package(url: "https://github.com/Neywa-Labs/mlx-audio-swift.git", exact: "0.2.1"),
        // Pinned to exact tag 0.33.0 (commit 7ede4fd6d05f63305c1c0ebf4f8c1909a637c574),
        // matching mlx-audio-swift v0.2.1 Package.resolved.
        .package(url: "https://github.com/ml-explore/mlx-swift.git", exact: "0.33.0"),
    ],
    targets: [
        .target(
            name: "NimiMLXRunnerCore",
            path: "Sources/NimiMLXRunnerCore"
        ),
        .executableTarget(
            name: "nimi-mlx-runner",
            dependencies: [
                "NimiMLXRunnerCore",
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MLXAudioCore", package: "mlx-audio-swift"),
                .product(name: "MLXAudioTTS", package: "mlx-audio-swift"),
            ],
            path: "Sources/nimi-mlx-runner"
        ),
        .testTarget(
            name: "NimiMLXRunnerCoreTests",
            dependencies: ["NimiMLXRunnerCore"],
            path: "Tests/NimiMLXRunnerCoreTests"
        ),
    ]
)
