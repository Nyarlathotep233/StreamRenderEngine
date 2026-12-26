using UnrealBuildTool;
public class StreamDemoEditorTarget : TargetRules
{
    public StreamDemoEditorTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("StreamDemo");
    }
}
