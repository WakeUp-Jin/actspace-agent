import AppKit
import Carbon.HIToolbox
import ScreenCaptureKit

final class Picker: NSObject, SCContentSharingPickerObserver {
    private let result: @MainActor (Result<SCContentFilter, Failure>) -> Void

    init(result: @escaping @MainActor (Result<SCContentFilter, Failure>) -> Void) {
        self.result = result
    }

    @MainActor
    func start() {
        let picker = SCContentSharingPicker.shared
        var configuration = SCContentSharingPickerConfiguration()
        configuration.allowedPickerModes = [.singleWindow]
        configuration.allowsChangingSelectedContent = false
        picker.defaultConfiguration = configuration
        picker.maximumStreamCount = 1
        picker.add(self)
        picker.isActive = true
        picker.present(using: .window)
    }

    @MainActor
    func close() {
        let picker = SCContentSharingPicker.shared
        picker.remove(self)
        picker.isActive = false
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        DispatchQueue.main.async { self.result(.failure(.cancelled)) }
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                             for stream: SCStream?) {
        DispatchQueue.main.async { self.result(.success(filter)) }
    }

    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        let reason = Capture.screenError(error)
        DispatchQueue.main.async { self.result(.failure(reason)) }
    }
}

final class EmergencyStop {
    private var handler: EventHandlerRef?
    private var hotKey: EventHotKeyRef?
    private let stop: () -> Void

    init(stop: @escaping () -> Void) throws {
        self.stop = stop
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        let installed = InstallEventHandler(target, { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            Unmanaged<EmergencyStop>.fromOpaque(context).takeUnretainedValue().stop()
            return noErr
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
        guard installed == noErr else { throw Failure.busy }
        let id = EventHotKeyID(signature: 0x41534355, id: 1)
        let status = RegisterEventHotKey(UInt32(kVK_Escape), UInt32(controlKey | optionKey),
                                         id, target, 0, &hotKey)
        guard status == noErr else { throw Failure.busy }
    }

    deinit {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let handler { RemoveEventHandler(handler) }
    }
}
