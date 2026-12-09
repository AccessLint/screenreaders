on run arguments
    set argumentCount to count of arguments
    if argumentCount is 1 and item 1 of arguments is "frontmost" then
        return my frontmostBundleID()
    end if
    if argumentCount is 2 and item 1 of arguments is "focus" then
        return my focusApp(item 2 of arguments)
    end if
    if (argumentCount is 3 or argumentCount is 4) and item 1 of arguments is "target" then
        set expectedPID to 0
        if argumentCount is 4 then set expectedPID to my parsePID(item 4 of arguments)
        my requireVoiceOver()
        with timeout of 3 seconds
            tell application id "com.apple.systemevents"
                set activeProcess to first application process whose frontmost is true
                return my verifyTarget(activeProcess, item 2 of arguments, item 3 of arguments, expectedPID)
            end tell
        end timeout
    end if
    if (argumentCount is 4 or argumentCount is 5) and item 1 of arguments is "type-test-text" then
        set testText to item 4 of arguments
        my validateTestText(testText)
        set expectedPID to missing value
        if argumentCount is 5 then set expectedPID to my parsePID(item 5 of arguments)
        return my sendInput(missing value, testText, item 2 of arguments, item 3 of arguments, expectedPID)
    end if
    if argumentCount is 2 or argumentCount is 3 or argumentCount is 4 then
        set actionName to item 1 of arguments
        set shortcut to my shortcutFor(actionName)
        set expectedWindow to missing value
        set expectedPID to missing value
        if argumentCount ≥ 3 then set expectedWindow to item 3 of arguments
        if argumentCount is 4 then set expectedPID to my parsePID(item 4 of arguments)
        if actionName is "close-test-tab" and (expectedWindow is missing value or expectedWindow is "") then
            error "Give the confirmed test window title before closing its tab."
        end if
        if actionName is "vo-activity-chooser" and (expectedPID is missing value or expectedWindow is "") then
            error "Give the confirmed test window title and process ID before opening the Activity Chooser."
        end if
        return my sendInput(shortcut, missing value, item 2 of arguments, expectedWindow, expectedPID)
    end if
    error "Usage: osascript send-key.applescript frontmost | focus APP-ID | target APP-ID WINDOW-TITLE [PID] | ACTION APP-ID [WINDOW-TITLE [PID]] | type-test-text APP-ID WINDOW-TITLE TEXT [PID]"
end run

on frontmostBundleID()
    with timeout of 3 seconds
        tell application id "com.apple.systemevents"
            return bundle identifier of first application process whose frontmost is true
        end tell
    end timeout
end frontmostBundleID

on focusApp(expectedBundleID)
    with timeout of 3 seconds
        tell application id "com.apple.systemevents"
            try
                set targetProcess to first application process whose bundle identifier is expectedBundleID
            on error errorText number errorCode
                if errorCode is -1728 then error "Open the target app before focusing it." number errorCode
                error errorText number errorCode
            end try
            set frontmost of targetProcess to true
        end tell
    end timeout
end focusApp

on validateTestText(testText)
    if testText is "" then error "Give nonempty test text."
    repeat with testCharacter in characters of testText
        set characterCodes to id of (contents of testCharacter) as list
        repeat with characterCode in characterCodes
            if characterCode < 32 or characterCode > 126 then
                error "Use printable ASCII test text on one line."
            end if
        end repeat
    end repeat
end validateTestText

on parsePID(pidText)
    set processID to pidText as integer
    if processID < 1 or (processID as text) is not pidText then error "Give a positive process ID." number -27001
    return processID
end parsePID

on requireVoiceOver()
    if not (application id "com.apple.VoiceOver" is running) then
        error "VoiceOver is off. Turn it on before testing." number -27001
    end if
end requireVoiceOver

on verifyTarget(activeProcess, expectedBundleID, expectedWindow, expectedPID)
    tell application id "com.apple.systemevents"
        set activeBundleID to bundle identifier of activeProcess
        considering case
            if activeBundleID is not expectedBundleID then
                error "Expected foreground app " & expectedBundleID & ". Focus it and retry." number -27001
            end if
        end considering
        if expectedPID is not missing value then
            set activePID to unix id of activeProcess
            if expectedPID is not 0 and activePID is not expectedPID then
                error "The foreground app process changed." number -27001
            end if
            if expectedWindow is "" or expectedWindow is missing value then
                error "Give the confirmed test window title." number -27001
            end if
            set windowTitles to get name of every window of activeProcess
            set matches to 0
            repeat with candidateTitle in windowTitles
                considering case
                    if contents of candidateTitle is expectedWindow then set matches to matches + 1
                end considering
            end repeat
            if matches is not 1 then error "The intended test window title must identify one window in the foreground app." number -27001
        end if
        if expectedWindow is not missing value then
            my verifyFocusedWindow(activeProcess, expectedWindow)
        end if
        if expectedPID is not missing value then return activePID as text
    end tell
end verifyTarget

on verifyFocusedWindow(activeProcess, expectedWindow)
    tell application id "com.apple.systemevents"
        set focusedWindow to value of attribute "AXFocusedWindow" of activeProcess
        if focusedWindow is missing value then error "The foreground app has no focused window." number -27001
        considering case
            if name of focusedWindow is not expectedWindow then
                error "The foreground window does not match the intended test window." number -27001
            end if
        end considering
    end tell
end verifyFocusedWindow

on sendInput(shortcut, testText, expectedBundleID, expectedWindow, expectedPID)
    my requireVoiceOver()

    if testText is missing value then
        set keyboardCode to item 2 of shortcut
        set heldKeys to item 3 of shortcut
    else if expectedWindow is "" then
        error "Give the confirmed test window title before typing."
    end if

    with timeout of 3 seconds
        tell application id "com.apple.systemevents"
            set activeProcess to first application process whose frontmost is true
            my verifyTarget(activeProcess, expectedBundleID, expectedWindow, expectedPID)
            if testText is not missing value then
                set focusedControl to value of attribute "AXFocusedUIElement" of activeProcess
                if focusedControl is missing value then error "Focus the test text field before typing." number -27001
                set controlRole to value of attribute "AXRole" of focusedControl
                if controlRole is not "AXTextField" and controlRole is not "AXTextArea" then
                    error "Focus the test text field before typing." number -27001
                end if
            end if
            if expectedPID is not missing value then
                set activeProcess to first application process whose frontmost is true
                if unix id of activeProcess is not expectedPID then
                    error "The foreground app process changed before input." number -27001
                end if
                my verifyFocusedWindow(activeProcess, expectedWindow)
                if testText is not missing value then
                    if (value of attribute "AXFocusedUIElement" of activeProcess) is not focusedControl then
                        error "The focused test field changed before input." number -27001
                    end if
                end if
            end if
            try
                if testText is missing value then
                    key code keyboardCode using heldKeys
                else
                    keystroke testText
                end if
            on error errorText number errorCode
                if errorCode is -1719 then
                    error "macOS blocked keyboard delivery. Check Accessibility access for the app hosting this shell." number errorCode
                end if
                error errorText number errorCode
            end try
        end tell
    end timeout
end sendInput

on shortcutFor(actionName)
    using terms from application id "com.apple.systemevents"
        set shortcuts to {¬
            {"vo-next", 124, {control down, option down}}, ¬
            {"vo-previous", 123, {control down, option down}}, ¬
            {"vo-interact", 125, {control down, option down, shift down}}, ¬
            {"vo-stop-interacting", 126, {control down, option down, shift down}}, ¬
            {"vo-to-keyboard", 118, {control down, option down, shift down}}, ¬
            {"probe-toggle-vo-tracking", 99, {control down, option down, shift down}}, ¬
            {"vo-activate", 49, {control down, option down}}, ¬
            {"vo-rotor", 32, {control down, option down}}, ¬
            {"vo-activity-chooser", 7, {control down, option down}}, ¬
            {"close-test-tab", 13, {command down}}, ¬
            {"left", 123, {}}, {"right", 124, {}}, {"up", 126, {}}, {"down", 125, {}}, ¬
            {"return", 36, {}}, {"escape", 53, {}}, {"tab", 48, {}}, {"shift-tab", 48, {shift down}}}
    end using terms from
    repeat with shortcut in shortcuts
        if item 1 of shortcut is actionName then return contents of shortcut
    end repeat
    error "Unknown action. See the VoiceOver Testing skill for supported actions."
end shortcutFor
