#pragma once
#include "CoreMinimal.h"

// Health is produced by the game thread. A hung renderer cannot pass readiness by keeping its socket open.
struct FTwinRuntime
{
    static void ApplyLimits();
    void Begin();
    void Tick(bool bReady);
    void CameraMoved();
    int32 Target = 30;
private:
    FString ReportPath;
    void UpdateOutput();
    void ApplyRate(bool bMoving);
    void ApplyQuality(int32 Preference, int32 Tier);
    void UpdateBudget();
    int32 AdaptiveMode = 0, QualityTier = 2, ScaleFloor = 0, ScaleCeiling = 100;
    float BudgetMs = 0;
    double GpuSum = 0., GameSum = 0., RenderSum = 0.;
    int32 Samples = 0;
    double MotionUntil = 0.;
    int32 StillLow = 0, StillHigh = 0, MotionLow = 0, MotionHigh = 0;
    bool bMotionRate = false;
    int32 WidthLimit = 0, HeightLimit = 0, RateLimit = 0;
    int32 AppliedWidth = 0, AppliedHeight = 0;
    double LastTime = 0.;
    int32 Frames = 0;
    double PrevFrame = 0.;
    double MaxFrameMs = 0., WindowMaxMs = 0., LastSlowMs = 0.;
    double LastCollection = 0., WorstGcMs = 0.;
    int64 LastSlowUtcMs = 0, LastGcUtcMs = 0;
    int32 SlowCount = 0, GcReports = 0;
};
