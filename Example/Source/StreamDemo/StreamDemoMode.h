#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "TwinRuntime.h"
#include "StreamDemoMode.generated.h"

UCLASS()
class AStreamDemoMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    AStreamDemoMode();
    virtual void StartPlay() override;
    virtual void Tick(float DeltaSeconds) override;

private:
    void BindStream();
    void HandleInput(const FString& Payload);
    void PositionCamera();
    UPROPERTY() TObjectPtr<class UStaticMesh> Cube;
    UPROPERTY() TObjectPtr<class ACameraActor> Camera;
    FTwinRuntime Runtime;
    bool bBound = false;
    bool bOrbit = true;
    double Angle = 0.;
    double Distance = 1250.;
};
