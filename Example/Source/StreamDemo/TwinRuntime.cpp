#include "TwinRuntime.h"
#include "Engine/Engine.h"
#include "UnrealEngine.h"
#include "Misc/Paths.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformFile.h"
#include "HAL/IConsoleManager.h"
#include "RHI.h"
#include "DynamicRHI.h"
#include "DynamicResolutionState.h"
#include "RenderTimer.h"
#include "PixelFormat.h"
#include "UObject/GarbageCollection.h"
#include "Misc/DateTime.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

namespace
{
    int64 UtcMs()
    {
        const FDateTime Stamp = FDateTime::UtcNow();
        return Stamp.ToUnixTimestamp()*1000 + Stamp.GetMillisecond();
    }

    int ReadInt(const TCHAR* Name, int Default=0)
    {
        IConsoleVariable* V=IConsoleManager::Get().FindConsoleVariable(Name);
        return V ? V->GetInt() : Default;
    }
    // Explicit, bounded presentation presets. No console input is exposed to a client.
    void SetFeature(const TCHAR* Name, int Value)
    {
        if (IConsoleVariable* V=IConsoleManager::Get().FindConsoleVariable(Name))
            if (V->GetInt()!=Value) V->Set(Value,ECVF_SetByCode);
    }
    void SetScalar(const TCHAR* Name, float Value)
    {
        if (IConsoleVariable* V=IConsoleManager::Get().FindConsoleVariable(Name))
            if (!FMath::IsNearlyEqual(V->GetFloat(),Value)) V->Set(Value,ECVF_SetByCode);
    }
    void ConfigureLighting()
    {
        FString Quality;
        FParse::Value(FCommandLine::Get(),TEXT("TwinQuality="),Quality);
        const bool Light=Quality.Equals(TEXT("Light"),ESearchCase::IgnoreCase);
        const bool High=Quality.Equals(TEXT("High"),ESearchCase::IgnoreCase);
        SetFeature(TEXT("r.Lumen.DiffuseIndirect.Allow"),Light?0:1);
        SetFeature(TEXT("r.Lumen.Reflections.Allow"),Light?0:1);
        if (!Light)
        {
            SetFeature(TEXT("r.Lumen.Reflections.DownsampleFactor"),High?1:2);
            SetFeature(TEXT("r.Lumen.ScreenProbeGather.DownsampleFactor"),High?16:24);
            SetFeature(TEXT("r.Lumen.ScreenProbeGather.RadianceCache.ProbeResolution"),High?32:16);
            SetFeature(TEXT("r.Lumen.ScreenProbeGather.RadianceCache.NumProbesToTraceBudget"),High?300:144);
            SetFeature(TEXT("r.Lumen.Reflections.ScreenSpaceReconstruction.NumSamples"),High?5:3);
        }
    }
    void OverrideInt(const TCHAR* Name, const TCHAR* Cmd, int Min, int Max)
    {
        int Value=0;
        if (FParse::Value(FCommandLine::Get(),Cmd,Value) && Value>=Min && Value<=Max)
            if (IConsoleVariable* V=IConsoleManager::Get().FindConsoleVariable(Name))
                if (V->GetInt()!=Value) V->Set(Value, ECVF_SetByCode);
    }
}
void FTwinRuntime::ApplyLimits()
{
#if !WITH_EDITOR
    ConfigureLighting();
    OverrideInt(TEXT("PixelStreaming2.WebRTC.MinPort"), TEXT("PixelStreamingWebRTCMinPort="),1024,65532);
    OverrideInt(TEXT("PixelStreaming2.WebRTC.MaxPort"), TEXT("PixelStreamingWebRTCMaxPort="),1027,65535);
    OverrideInt(TEXT("PixelStreaming2.WebRTC.MinBitrate"), TEXT("PixelStreamingWebRTCMinBitrate="),100000,200000000);
    OverrideInt(TEXT("PixelStreaming2.WebRTC.MaxBitrate"), TEXT("PixelStreamingWebRTCMaxBitrate="),100000,200000000);
    OverrideInt(TEXT("PixelStreaming2.WebRTC.StartBitrate"), TEXT("PixelStreamingWebRTCStartBitrate="),100000,200000000);
    OverrideInt(TEXT("PixelStreaming2.WebRTC.Fps"), TEXT("PixelStreamingWebRTCFps="),15,60);
#endif
}
void FTwinRuntime::Begin()
{
    ApplyLimits();
#if !WITH_EDITOR
    FString Quality;
    FParse::Value(FCommandLine::Get(),TEXT("TwinQuality="),Quality);
    const int32 RenderScale=Quality.Equals(TEXT("Light"),ESearchCase::IgnoreCase)?78:
        (Quality.Equals(TEXT("High"),ESearchCase::IgnoreCase)?112:100);
    if(auto* V=IConsoleManager::Get().FindConsoleVariable(TEXT("r.ScreenPercentage")))
        V->Set(float(RenderScale),ECVF_SetByCode);
#endif
    FParse::Value(FCommandLine::Get(),TEXT("TwinFPS="),Target);
    if (FParse::Param(FCommandLine::Get(),TEXT("TwinAutoSize")))
    {
        FParse::Value(FCommandLine::Get(),TEXT("ResX="),WidthLimit);
        FParse::Value(FCommandLine::Get(),TEXT("ResY="),HeightLimit);
    }
    if (FParse::Param(FCommandLine::Get(),TEXT("TwinAutoRate")))
    {
        FParse::Value(FCommandLine::Get(),TEXT("PixelStreamingWebRTCMaxBitrate="),RateLimit);
        int32 Ceiling=0;
        if (FParse::Value(FCommandLine::Get(),TEXT("TwinRateCeiling="),Ceiling) && Ceiling>RateLimit && Ceiling<=140000000)
            RateLimit=Ceiling;
    }
    Target=FMath::Clamp(Target,15,60);
    if (!GIsEditor && GEngine) GEngine->SetMaxFPS(static_cast<float>(Target));
#if !WITH_EDITOR
    int32 Mode=0;
    if (WidthLimit && HeightLimit && GEngine && GRHISupportsDynamicResolution &&
        GDynamicRHI && GDynamicRHI->GetInterfaceType()==ERHIInterfaceType::D3D12 &&
        FParse::Value(FCommandLine::Get(),TEXT("TwinAdaptive="),Mode) && Mode>=1 && Mode<=3)
    {
        ScaleCeiling=FMath::Min(RenderScale,100);
        SetFeature(TEXT("r.AntiAliasingMethod"),4);
        SetFeature(TEXT("r.TemporalAA.Upsampling"),1);
        // High TSR keeps flicker rejection with a 100% history instead of Epic's 200%.
        SetFeature(TEXT("sg.AntiAliasingQuality"),2);
        SetScalar(TEXT("r.DynamicRes.MaxScreenPercentage"),float(ScaleCeiling));
        ApplyQuality(Mode,2);
        SetFeature(TEXT("r.DynamicRes.OperationMode"),2);
    }
#endif
    FString File;
    if (FParse::Value(FCommandLine::Get(),TEXT("TwinHealth="),File))
    {
        FPaths::NormalizeFilename(File);
        const FString Leaf=FPaths::GetCleanFilename(File);
        if (!FPaths::IsRelative(File) && !File.Contains(TEXT("..")) &&
            FPaths::GetCleanFilename(FPaths::GetPath(File)).Equals(TEXT("state"),ESearchCase::IgnoreCase) &&
            Leaf.StartsWith(TEXT("render-")) && Leaf.EndsWith(TEXT(".json")) && Leaf.Len()<72)
            ReportPath=File;
    }
    LastTime=FPlatformTime::Seconds();
}

void FTwinRuntime::UpdateBudget()
{
    if (!AdaptiveMode) return;
    // Relax the GPU time target on stationary views. The FPS cap never changes.
    const float Relax=bMotionRate || AdaptiveMode==1 ? 1.f : (AdaptiveMode==2 ? 1.12f : 1.35f);
    BudgetMs=1000.f*Relax/Target;
    SetScalar(TEXT("r.DynamicRes.FrameTimeBudget"),BudgetMs);
}

void FTwinRuntime::ApplyQuality(int32 Preference, int32 Tier)
{
    if (AdaptiveMode==Preference && QualityTier==Tier) return;
    AdaptiveMode=Preference;
    QualityTier=Tier;
    ScaleFloor=FMath::Min(ScaleCeiling,Preference==1 ? 55 : Preference==2 ? 67 : 80);
    SetScalar(TEXT("r.DynamicRes.MinScreenPercentage"),float(ScaleFloor));
    UpdateBudget();
    SetFeature(TEXT("sg.PostProcessQuality"),Tier+1);
    SetFeature(TEXT("r.MotionBlurQuality"),0);
    SetFeature(TEXT("r.Shadow.Virtual.SMRT.RayCountDirectional"),Tier==2 ? 8 : Tier==1 ? 6 : 4);
    SetFeature(TEXT("r.Shadow.Virtual.SMRT.RayCountLocal"),Tier==2 ? 8 : Tier==1 ? 4 : 2);
    FString Quality;
    FParse::Value(FCommandLine::Get(),TEXT("TwinQuality="),Quality);
    if (!Quality.Equals(TEXT("Light"),ESearchCase::IgnoreCase))
    {
        const bool High=Quality.Equals(TEXT("High"),ESearchCase::IgnoreCase);
        SetFeature(TEXT("r.Lumen.Reflections.DownsampleFactor"),High && Tier==2 ? 1 : 2);
        SetFeature(TEXT("r.Lumen.Reflections.ScreenSpaceReconstruction.NumSamples"),Tier==2 ? (High?5:3) : Tier+1);
        SetFeature(TEXT("r.Lumen.ScreenProbeGather.RadianceCache.NumProbesToTraceBudget"),Tier==2 ? (High?300:144) : Tier==1 ? 108 : 80);
    }
}

void FTwinRuntime::CameraMoved()
{
    if (GIsEditor || ReportPath.IsEmpty() || (!WidthLimit && !RateLimit)) return;
    MotionUntil=FPlatformTime::Seconds()+1.8;
    // Use the pre-approved range on the first moving frame, without waiting for I/O.
    if (!bMotionRate) ApplyRate(true);
}

void FTwinRuntime::ApplyRate(bool bMoving)
{
    bMotionRate=bMoving;
    UpdateBudget();
    if (!StillHigh) return;
    const int32 Low=bMoving ? MotionLow : StillLow;
    const int32 High=bMoving ? MotionHigh : StillHigh;
    const TCHAR* MinName=TEXT("PixelStreaming2.WebRTC.MinBitrate");
    const TCHAR* MaxName=TEXT("PixelStreaming2.WebRTC.MaxBitrate");
    // Each cvar change refreshes every peer. Keep the range valid between writes.
    if (Low>ReadInt(MaxName)) SetFeature(MaxName,High);
    SetFeature(MinName,Low);
    SetFeature(MaxName,High);
}

// Only the local supervisor writes this bounded record next to the health file.
// The browser Command handler stays disabled. Never execute input as console text.
void FTwinRuntime::UpdateOutput()
{
    if (GIsEditor || (!WidthLimit && !RateLimit)) return;
    TUniquePtr<IFileHandle> Input(IPlatformFile::GetPlatformPhysical().OpenRead(*(ReportPath+TEXT(".output"))));
    if (!Input) return;
    const int64 Size=Input->Size();
    uint8 Bytes[80]={};
    if (Size<9 || Size>=80 || !Input->Read(Bytes,Size)) return;
    for (int64 I=0; I<Size; ++I)
        if ((Bytes[I]<'0' || Bytes[I]>'9') && Bytes[I]!=' ') return;
    TArray<FString> Fields;
    FString(UTF8_TO_TCHAR(reinterpret_cast<const char*>(Bytes))).ParseIntoArrayWS(Fields);
    if ((Fields.Num()!=5 && Fields.Num()!=7 && Fields.Num()!=9) || Fields[0]!=FString::FromInt(FPlatformProcess::GetCurrentProcessId())) return;
    int32 Values[8]={};
    for (int32 I=0; I<Fields.Num()-1; ++I)
    {
        if (Fields[I+1].Len()>9) return;
        Values[I]=FCString::Atoi(*Fields[I+1]);
    }
    const int32 W=Values[0], H=Values[1], Low=Values[2], High=Values[3];
    if (Fields.Num()==9)
    {
        if (!AdaptiveMode || Values[6]<1 || Values[6]>3 || Values[7]>2) return;
        ApplyQuality(Values[6],Values[7]);
    }
    if (W>=640 && W<=WidthLimit && W<=7680 && H>=360 && H<=HeightLimit && H<=4320 &&
        !(W%2 || H%2) && (AppliedWidth!=W || AppliedHeight!=H))
    {
        FSystemResolution::RequestResolutionChange(W,H,EWindowMode::Windowed);
        AppliedWidth=W;
        AppliedHeight=H;
    }
    if (Low>=100000 && Low<=High && High<=RateLimit && High<=140000000)
    {
        StillLow=MotionLow=Low;
        StillHigh=MotionHigh=High;
        if (Fields.Num()>=7 && Values[4]>=Low && Values[4]<=Values[5] &&
            Values[5]>=High && Values[5]<=RateLimit && Values[5]<=140000000)
        {
            MotionLow=Values[4];
            MotionHigh=Values[5];
        }
        ApplyRate(bMotionRate);
    }
}

void FTwinRuntime::Tick(bool bReady)
{
    ++Frames;
    const double Now=FPlatformTime::Seconds();
    if (bMotionRate && Now>=MotionUntil) ApplyRate(false);
    if (bReady && AdaptiveMode)
    {
        const double GpuMs=FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles());
        if (GpuMs>0. && GpuMs<1000.)
        {
            GpuSum+=GpuMs;
            GameSum+=FPlatformTime::ToMilliseconds(GGameThreadTime);
            RenderSum+=FPlatformTime::ToMilliseconds(GRenderThreadTime);
            ++Samples;
        }
    }
    // A 1.5 s FPS mean can conceal a brief game-thread stall. Track gaps separately from WebRTC.
    if (bReady && PrevFrame > 0. && !ReportPath.IsEmpty())
    {
        const double FrameMs = (Now-PrevFrame)*1000.;
        WindowMaxMs = FMath::Max(WindowMaxMs,FrameMs);
        MaxFrameMs = FMath::Max(MaxFrameMs,FrameMs);
        if (FrameMs > FMath::Max(100.,3000./Target))
        {
            LastSlowMs = FrameMs;
            LastSlowUtcMs = UtcMs();
            ++SlowCount;
        }
    }
    PrevFrame = bReady ? Now : 0.;
    const double Elapsed=Now-LastTime;
    if (Elapsed<1.5) return;
    if (!GIsEditor && GEngine && FMath::Abs(GEngine->GetMaxFPS()-Target)>0.5)
        GEngine->SetMaxFPS(static_cast<float>(Target));
    if (!ReportPath.IsEmpty())
    {
        if (bReady) UpdateOutput();
        // Report the adapter opened by this renderer, independent of the order of any telemetry list.
        // Session 0 is one prerequisite. A remote browser must still confirm video and control.
        int32 Session=-1;
#if PLATFORM_WINDOWS
        DWORD Id=0;
        if (::ProcessIdToSessionId(FPlatformProcess::GetCurrentProcessId(),&Id)) Session=static_cast<int32>(Id);
#endif
        const FString Adapter=GRHIAdapterName.Left(160).ReplaceCharWithEscapedChar();
        const FString Interface=GDynamicRHI?FString(GDynamicRHI->GetName()).Left(24).ReplaceCharWithEscapedChar():FString();
        IConsoleVariable* Codec=IConsoleManager::Get().FindConsoleVariable(TEXT("PixelStreaming2.Encoder.Codec"));
        const FString ConfiguredCodec=Codec?Codec->GetString().Left(20).ReplaceCharWithEscapedChar():FString();
        // The engine reports its most recent completed collection. A snapshot may skip intermediate passes.
        const double Collection = GetLastGCTime();
        const double GcMs = FMath::Max(0.,GetLastGCDuration()*1000.);
        if (Collection>0. && Collection != LastCollection)
        {
            LastCollection=Collection;
            WorstGcMs=FMath::Max(WorstGcMs,GcMs);
            LastGcUtcMs=UtcMs()-static_cast<int64>(FMath::Max(0.,Now-Collection)*1000.);
            ++GcReports;
        }
        FString Message=FString::Printf(TEXT("{\"pid\":%u,\"ready\":%s,\"fps\":%.1f,\"target\":%d,\"rtcFps\":%d,\"minPort\":%d,\"maxPort\":%d,\"kbps\":%d,\"screenPercentage\":%d,\"frame\":%llu,\"adapter\":\"%s\",\"rhi\":\"%s\",\"encoderCodec\":\"%s\",\"windowsSession\":%d,"),
            FPlatformProcess::GetCurrentProcessId(),bReady?TEXT("true"):TEXT("false"),Frames/Elapsed,Target,
            ReadInt(TEXT("PixelStreaming2.WebRTC.Fps")),ReadInt(TEXT("PixelStreaming2.WebRTC.MinPort")),
            ReadInt(TEXT("PixelStreaming2.WebRTC.MaxPort")),ReadInt(TEXT("PixelStreaming2.WebRTC.StartBitrate"))/1000,
            ReadInt(TEXT("r.ScreenPercentage")),static_cast<unsigned long long>(GFrameCounter),*Adapter,*Interface,*ConfiguredCodec,Session);
        Message+=FString::Printf(TEXT("\"outputProtocol\":1,\"outputWidth\":%d,\"outputHeight\":%d,\"maxKbps\":%d,"),
            GSystemResolution.ResX,GSystemResolution.ResY,ReadInt(TEXT("PixelStreaming2.WebRTC.MaxBitrate"))/1000);
        Message+=FString::Printf(TEXT("\"motionProtocol\":1,\"cameraMoving\":%s,\"minKbps\":%d,"),
            bMotionRate?TEXT("true"):TEXT("false"),ReadInt(TEXT("PixelStreaming2.WebRTC.MinBitrate"))/1000);
        if (AdaptiveMode && GEngine)
        {
            FDynamicResolutionStateInfos State;
            GEngine->GetDynamicResolutionCurrentStateInfos(State);
            const bool Enabled=State.Status==EDynamicResolutionStatus::Enabled;
            const float Percent=Enabled ? State.ResolutionFractionApproximations[GDynamicPrimaryResolutionFraction]*100.f : 0.f;
            const double N=FMath::Max(1,Samples);
            Message+=FString::Printf(TEXT("\"adaptiveProtocol\":1,\"adaptive\":{\"enabled\":%s,\"mode\":%d,\"tier\":%d,\"floor\":%d,\"ceiling\":%d,\"scale\":%.1f,\"budgetMs\":%.2f,\"gpuMs\":%.2f,\"gameMs\":%.2f,\"renderMs\":%.2f,\"aa\":%d,\"post\":%d,\"rays\":%d,\"probes\":%d},"),
                Enabled?TEXT("true"):TEXT("false"),AdaptiveMode,QualityTier,ScaleFloor,ScaleCeiling,
                FMath::IsFinite(Percent)?Percent:0.f,BudgetMs,GpuSum/N,GameSum/N,RenderSum/N,
                ReadInt(TEXT("r.AntiAliasingMethod")),ReadInt(TEXT("sg.PostProcessQuality")),
                ReadInt(TEXT("r.Shadow.Virtual.SMRT.RayCountDirectional")),
                ReadInt(TEXT("r.Lumen.ScreenProbeGather.RadianceCache.NumProbesToTraceBudget")));
        }
        Message+=FString::Printf(TEXT("\"lumenGI\":%d,\"lumenReflections\":%d,\"reflectionStep\":%d,\"probeStep\":%d,"),
            ReadInt(TEXT("r.Lumen.DiffuseIndirect.Allow")),ReadInt(TEXT("r.Lumen.Reflections.Allow")),
            ReadInt(TEXT("r.Lumen.Reflections.DownsampleFactor")),ReadInt(TEXT("r.Lumen.ScreenProbeGather.DownsampleFactor")));
        Message+=FString::Printf(TEXT("\"depthBits\":%d,\"nearCm\":%.2f,"),
            GPixelFormats[PF_DepthStencil].bIs24BitUnormDepthStencil?24:32,static_cast<double>(GNearClippingPlane));
        Message+=FString::Printf(TEXT("\"timing\":{\"windowMaxMs\":%.2f,\"peakMs\":%.2f,\"slowFrames\":%d,\"slowMs\":%.2f,\"slowUtcMs\":%lld,\"gcSnapshots\":%d,\"gcMs\":%.2f,\"peakGcMs\":%.2f,\"gcUtcMs\":%lld,\"actorClusters\":%d}}"),
            WindowMaxMs,MaxFrameMs,SlowCount,LastSlowMs,static_cast<long long>(LastSlowUtcMs),GcReports,GcMs,WorstGcMs,
            static_cast<long long>(LastGcUtcMs),ReadInt(TEXT("gc.ActorClusteringEnabled")));
        // The target is a single tiny JSON file under the service state directory.
        FTCHARToUTF8 Body(*Message);
        TUniquePtr<IFileHandle> File(IPlatformFile::GetPlatformPhysical().OpenWrite(*ReportPath));
        if (File) File->Write(reinterpret_cast<const uint8*>(Body.Get()),Body.Length());
    }
    Frames=0;
    GpuSum=GameSum=RenderSum=0.;
    Samples=0;
    WindowMaxMs=0.;
    LastTime=Now;
}
