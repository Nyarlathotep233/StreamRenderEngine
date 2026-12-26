#include "Modules/ModuleManager.h"
#include "TwinRuntime.h"
#include "Misc/CoreDelegates.h"

class FTwinModule final : public FDefaultGameModuleImpl
{
    FDelegateHandle Hook;
public:
    virtual void StartupModule() override
    {
        FDefaultGameModuleImpl::StartupModule();
        FTwinRuntime::ApplyLimits();
        Hook=FCoreDelegates::GetOnPostEngineInit().AddStatic(&FTwinRuntime::ApplyLimits);
    }
    virtual void ShutdownModule() override
    {
        FCoreDelegates::GetOnPostEngineInit().Remove(Hook);
        FDefaultGameModuleImpl::ShutdownModule();
    }
};
IMPLEMENT_PRIMARY_GAME_MODULE(FTwinModule, StreamDemo, "StreamDemo");
