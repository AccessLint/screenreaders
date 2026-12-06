import AppKit

@MainActor
final class CompanionSettingsWindow: NSWindow {
    private let sdkButton: NSButton
    private let codexButton: NSButton
    private let revokeButton: NSButton
    private let connectedButton: NSButton
    private let connectionDetail = NSTextField(wrappingLabelWithString: "")
    private let codexDetail = NSTextField(wrappingLabelWithString: "")
    private let accessDetail = NSTextField(wrappingLabelWithString: "")

    init(
        title: String, target: NSObject, copySDK: Selector, copyCodex: Selector, revoke: Selector,
        connect: Selector
    ) {
        connectedButton = NSButton(title: "Connect a Mac", target: target, action: connect)
        sdkButton = NSButton(title: "Copy SDK Access", target: target, action: copySDK)
        revokeButton = NSButton(title: "Revoke All Access", target: target, action: revoke)
        codexButton = NSButton(title: "Copy Codex Setup", target: target, action: copyCodex)

        #if VOICEOVER_CONNECT_PILOT
            let height: CGFloat = 355
        #else
            let height: CGFloat = 270
        #endif
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 490, height: height),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        self.title = title
        isReleasedWhenClosed = false

        let sdkRow = Self.row(
            "SDK",
            detail: NSTextField(
                wrappingLabelWithString: "Paste into your test shell. Access lasts 30 minutes."),
            button: sdkButton)
        let codexRow = Self.row("Codex", detail: codexDetail, button: codexButton)
        let accessRow = Self.row("Companion access", detail: accessDetail, button: revokeButton)
        let divider = NSBox()
        divider.boxType = .separator

        var rows: [NSView] = [Self.heading("Setup"), sdkRow, codexRow, divider, accessRow]
        #if VOICEOVER_CONNECT_PILOT
            let connectedRow = Self.row(
                "AccessLint", detail: connectionDetail, button: connectedButton)
            rows.append(connectedRow)
        #endif
        let stack = NSStackView(views: rows)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false

        let content = NSView()
        content.addSubview(stack)
        contentView = content
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 24),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: content.bottomAnchor, constant: -24),
            sdkRow.widthAnchor.constraint(equalTo: stack.widthAnchor),
            codexRow.widthAnchor.constraint(equalTo: stack.widthAnchor),
            divider.widthAnchor.constraint(equalTo: stack.widthAnchor),
            accessRow.widthAnchor.constraint(equalTo: stack.widthAnchor),
        ])
        #if VOICEOVER_CONNECT_PILOT
            connectedRow.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        #endif
        center()
    }

    func update(canCopySDK: Bool, canCopyCodex: Bool, canRevokeAccess: Bool, accessStatus: String) {
        sdkButton.isEnabled = canCopySDK
        codexButton.isEnabled = canCopyCodex
        codexDetail.stringValue =
            canCopyCodex
            ? "Run on this Mac, then choose Allow MCP Access in the menu bar when prompted."
            : "MCP launcher is missing. Reinstall VoiceOver Companion."
        revokeButton.isEnabled = canRevokeAccess
        accessDetail.stringValue = accessStatus
    }

    func updateConnection(ready: Bool, connected: Bool, status: String) {
        connectedButton.isEnabled = ready
        connectedButton.title = connected ? "Disconnect Mac" : "Connect a Mac"
        connectionDetail.stringValue = status
    }

    private static func heading(_ title: String) -> NSTextField {
        let label = NSTextField(labelWithString: title)
        label.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        return label
    }

    private static func row(_ title: String, detail: NSTextField, button: NSButton) -> NSStackView {
        detail.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        detail.textColor = .secondaryLabelColor
        button.bezelStyle = .rounded
        button.setContentHuggingPriority(.required, for: .horizontal)

        let labels = NSStackView(views: [heading(title), detail])
        labels.orientation = .vertical
        labels.alignment = .leading
        labels.spacing = 3

        let row = NSStackView(views: [labels, button])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 18
        return row
    }
}
