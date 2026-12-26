using UnrealBuildTool;
public class StreamDemo : ModuleRules
{
    public StreamDemo(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "InputCore" });
        PrivateDependencyModuleNames.Add("RenderCore");
        if (Target.bBuildEditor) PrivateDependencyModuleNames.Add("ImageCore");
        PrivateDependencyModuleNames.AddRange(new[] { "Json", "PixelStreaming2", "PixelStreaming2Core", "PixelStreaming2Input", "RHI", "Slate", "SlateCore" });
    }
}
