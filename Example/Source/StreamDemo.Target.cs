using UnrealBuildTool;
public class StreamDemoTarget : TargetRules
{
    public StreamDemoTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("StreamDemo");
    }
}
