import AppKit

@MainActor
final class CompanionSettingsWindow: NSWindow {
    private let sdkButton: NSButton
    private let revokeButton: NSButton
    private let accessDetail = NSTextField(labelWithString: "")

    init(
        title: String, target: NSObject, copySDK: Selector, copyCodex: Selector, revoke: Selector
    ) {
        sdkButton = NSButton(title: "Copy SDK Access", target: target, action: copySDK)
        revokeButton = NSButton(title: "Revoke All Access", target: target, action: revoke)
        let codexButton = NSButton(title: "Copy Codex Setup", target: target, action: copyCodex)

        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 490, height: 246),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        self.title = title
        isReleasedWhenClosed = false

        let sdkRow = Self.row(
            "SDK", detail: NSTextField(labelWithString: "Run the command in your test shell."),
            button: sdkButton)
        let codexRow = Self.row(
            "Codex",
            detail: NSTextField(labelWithString: "Run the command to register the MCP server."),
            button: codexButton)
        let accessRow = Self.row("Local access", detail: accessDetail, button: revokeButton)
        let divider = NSBox()
        divider.boxType = .separator

        let stack = NSStackView(views: [
            Self.heading("Setup"), sdkRow, codexRow, divider, accessRow,
        ])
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
        center()
    }

    func update(canCopySDK: Bool, hasAccess: Bool) {
        sdkButton.isEnabled = canCopySDK
        revokeButton.isEnabled = hasAccess
        accessDetail.stringValue =
            hasAccess
            ? "Revoking access also stops any session."
            : "No SDK or MCP access is active."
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
