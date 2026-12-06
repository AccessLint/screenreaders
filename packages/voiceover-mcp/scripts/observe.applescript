use framework "Foundation"
use framework "AppKit"
use scripting additions

on run arguments
    set usageText to "Usage: osascript observe.applescript [status | instance | quit INSTANCE | phrase | cursors | sample | watch SECONDS (1-30)]"
    if (count of arguments) is 0 then set arguments to {"phrase"}
    set mode to item 1 of arguments

    if mode is "status" and (count of arguments) is 1 then
        if my voiceOverIsRunning() and my voiceOverIsEnabled() then return "on"
        return "off"
    end if
    if mode is "instance" and (count of arguments) is 1 then
        set voiceOverApp to my runningVoiceOver()
        if voiceOverApp is missing value then return ""
        return my instanceToken(voiceOverApp)
    end if
    if mode is "quit" and (count of arguments) is 2 then
        return my turnVoiceOverOff(item 2 of arguments)
    end if

    if mode is "phrase" and (count of arguments) is 1 then
        return my readPhrase()
    end if
    if mode is "cursors" and (count of arguments) is 1 then
        return my readCursors()
    end if
    if mode is "sample" and (count of arguments) is 1 then
        return my readSample()
    end if

    if mode is "watch" and (count of arguments) is 2 then
        set durationText to item 2 of arguments
        try
            set duration to durationText as integer
        on error
            error usageText
        end try
        if duration < 1 or duration > 30 or (duration as text) is not durationText then error usageText
        return my watchPhrases(duration)
    end if

    error usageText
end run

on voiceOverIsRunning()
    return application id "com.apple.VoiceOver" is running
end voiceOverIsRunning

on voiceOverIsEnabled()
    set workspace to current application's NSWorkspace's sharedWorkspace()
    return workspace's isVoiceOverEnabled() as boolean
end voiceOverIsEnabled

on runningVoiceOver()
    set matches to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:"com.apple.VoiceOver"
    set matchCount to matches's |count|() as integer
    if matchCount is 1 then return matches's firstObject()
    if matchCount is 0 and not my voiceOverIsRunning() then return missing value
    error "The running VoiceOver instance could not be identified."
end runningVoiceOver

on instanceToken(voiceOverApp)
    set processIdentifier to voiceOverApp's processIdentifier() as integer
    if processIdentifier < 1 then error "The running VoiceOver instance has no process ID."
    -- VoiceOver is launched by launchd, so NSRunningApplication can omit its launch date.
    set launchTimestamp to my processField(processIdentifier, "lstart")
    if launchTimestamp is "" or (voiceOverApp's isTerminated() as boolean) then error "The running VoiceOver instance has no launch time."
    return (processIdentifier as text) & ":" & launchTimestamp
end instanceToken

on processField(processIdentifier, fieldName)
    set output to do shell script "LC_ALL=C TZ=UTC /bin/ps -p " & processIdentifier & " -o " & quoted form of (fieldName & "=")
    set outputString to current application's NSString's stringWithString:output
    set whitespace to current application's NSCharacterSet's whitespaceAndNewlineCharacterSet()
    return (outputString's stringByTrimmingCharactersInSet:whitespace) as text
end processField

on turnVoiceOverOff(expectedInstance)
    set voiceOverApp to my runningVoiceOver()
    if voiceOverApp is missing value then return "changed"
    if my instanceToken(voiceOverApp) is not expectedInstance then return "changed"

    -- AppKit can report launch completion before VoiceOver handles Command-F5.
    set processIdentifier to voiceOverApp's processIdentifier() as integer
    set startupAges to {"00:00", "00:01", "00:02", "00:03"}
    if my processField(processIdentifier, "etime") is in startupAges then
        set processInfo to current application's NSProcessInfo's processInfo()
        set readinessDeadline to (processInfo's systemUptime() as real) + 4.25
        repeat while my processField(processIdentifier, "etime") is in startupAges
            if voiceOverApp's isTerminated() as boolean then return "changed"
            if not my voiceOverIsEnabled() then exit repeat
            if (processInfo's systemUptime() as real) ≥ readinessDeadline then error "VoiceOver is still starting. Retry cleanup once it settles."
            delay 0.1
        end repeat
        set voiceOverApp to my runningVoiceOver()
        if voiceOverApp is missing value then return "changed"
        if my instanceToken(voiceOverApp) is not expectedInstance then return "changed"
    end if

    -- Quitting the app can leave the system accessibility setting enabled.
    if voiceOverApp's isTerminated() as boolean then return "changed"
    if not my voiceOverIsEnabled() then return "stopped"
    with timeout of 2 seconds
        tell application "System Events" to key code 96 using {command down} -- Command-F5
    end timeout
    return "stopped"
end turnVoiceOverOff

on readPhrase()
    my requireVoiceOver()

    with timeout of 2 seconds
        tell application id "com.apple.VoiceOver"
            set spokenText to content of last phrase
        end tell
    end timeout

    if spokenText is missing value then return ""
    return spokenText as text
end readPhrase

on readCursors()
    set {voiceOverItem, keyboardItem} to my readCursorValues()
    return "VoiceOver cursor: " & voiceOverItem & linefeed & "Keyboard cursor: " & keyboardItem
end readCursors

on readCursorValues()
    my requireVoiceOver()
    with timeout of 2 seconds
        tell application id "com.apple.VoiceOver"
            set voiceOverItem to text under cursor of vo cursor
            set keyboardItem to text under cursor of keyboard cursor
        end tell
    end timeout

    if voiceOverItem is missing value then set voiceOverItem to ""
    if keyboardItem is missing value then set keyboardItem to ""
    return {voiceOverItem as text, keyboardItem as text}
end readCursorValues

on readSample()
    set spokenText to my readPhrase()
    set {voiceOverItem, keyboardItem} to my readCursorValues()
    set sampleRecord to {|phrase|:spokenText, |voiceOverCursor|:voiceOverItem, |keyboardCursor|:keyboardItem}
    set jsonData to current application's NSJSONSerialization's dataWithJSONObject:sampleRecord options:0 |error|:(missing value)
    return (current application's NSString's alloc()'s initWithData:jsonData encoding:(current application's NSUTF8StringEncoding)) as text
end readSample

on requireVoiceOver()
    if not my voiceOverIsRunning() then error "VoiceOver is off. Turn it on before sampling phrases or cursors."
end requireVoiceOver

on watchPhrases(duration)
    set previousSample to my readPhrase()
    set observations to "baseline: " & previousSample
    set processInfo to current application's NSProcessInfo's processInfo()
    set deadline to (processInfo's systemUptime() as real) + duration

    repeat while (processInfo's systemUptime() as real) < deadline
        delay 0.15
        set currentSample to my readPhrase()
        considering case, punctuation, white space and diacriticals
            if currentSample is not previousSample then
                set observations to observations & linefeed & "observed: " & currentSample
            end if
        end considering
        set previousSample to currentSample
    end repeat

    return observations
end watchPhrases
