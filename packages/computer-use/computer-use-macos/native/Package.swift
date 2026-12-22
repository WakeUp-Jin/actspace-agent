// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ActSpaceComputerUse",
    platforms: [.macOS("15.2")],
    targets: [
        .executableTarget(name: "ActSpaceComputerUse"),
        .testTarget(name: "ComputerUseTests", dependencies: ["ActSpaceComputerUse"]),
    ],
    swiftLanguageModes: [.v5]
)
