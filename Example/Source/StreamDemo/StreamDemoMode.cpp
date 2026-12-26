#include "StreamDemoMode.h"
#include "Camera/CameraActor.h"
#include "Components/StaticMeshComponent.h"
#include "Components/LightComponent.h"
#include "Engine/DirectionalLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "IPixelStreaming2Module.h"
#include "IPixelStreaming2Streamer.h"
#include "IPixelStreaming2InputHandler.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/MemoryReader.h"
#include "UObject/ConstructorHelpers.h"

AStreamDemoMode::AStreamDemoMode()
{
    static ConstructorHelpers::FObjectFinder<UStaticMesh> Shape(TEXT("/Engine/BasicShapes/Cube.Cube"));
    Cube = Shape.Object;
    DefaultPawnClass = nullptr;
    PrimaryActorTick.bCanEverTick = true;
    PrimaryActorTick.bStartWithTickEnabled = true;
}

void AStreamDemoMode::StartPlay()
{
    Super::StartPlay();
    Runtime.Begin();
    UWorld* World = GetWorld();
    // A deterministic skyline built at runtime from one engine primitive.
    auto Box = [this, World](const FVector& Location, const FVector& Size)
    {
        AStaticMeshActor* Actor = World->SpawnActor<AStaticMeshActor>(Location, FRotator::ZeroRotator);
        if (!Actor) return;
        UStaticMeshComponent* Part = Actor->GetStaticMeshComponent();
        Part->SetMobility(EComponentMobility::Movable);
        Part->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Part->SetStaticMesh(Cube);
        Part->SetWorldScale3D(Size / 100.);
    };
    Box(FVector(0,0,-15), FVector(1200,1200,30));
    for (int32 X = -3; X <= 3; ++X)
    {
        for (int32 Y = -3; Y <= 3; ++Y)
        {
            if (X == 0 || Y == 0) continue;
            const double Height = 60. + ((X*X + Y*Y*5 + X*Y*3 + 30) % 10)*32.;
            Box(FVector(X*150.,Y*150.,Height*.5), FVector(104,104,Height));
        }
    }
    Box(FVector(0,0,260), FVector(114,114,520));
    auto Light = [World](FRotator Rotation, const FLinearColor& Color, float Intensity)
    {
        if (ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(FVector(0,0,900),Rotation))
        {
            auto* Component = Sun->GetLightComponent();
            Component->SetMobility(EComponentMobility::Movable);
            Component->SetLightColor(Color);
            Component->SetIntensity(Intensity);
        }
    };
    Light(FRotator(-42,32,0), FLinearColor(1.f,.81f,.59f), 4.f);
    Light(FRotator(-30,212,0), FLinearColor(.22f,.63f,1.f), 2.5f);
    Camera = World->SpawnActor<ACameraActor>();
    PositionCamera();
    if (auto* PC = World->GetFirstPlayerController())
    {
        PC->bAutoManageActiveCameraTarget = false;
        PC->SetViewTarget(Camera);
    }
    BindStream();
}

void AStreamDemoMode::PositionCamera()
{
    if (!IsValid(Camera)) return;
    const FVector Eye(Distance*FMath::Cos(Angle), Distance*FMath::Sin(Angle), Distance*.58);
    Camera->SetActorLocationAndRotation(Eye, (FVector(0,0,135)-Eye).Rotation());
}

void AStreamDemoMode::BindStream()
{
    if (bBound || !IPixelStreaming2Module::IsAvailable()) return;
    auto& Module = IPixelStreaming2Module::Get();
    if (!Module.IsReady()) return;
    Module.ForEachStreamer([this](TSharedPtr<IPixelStreaming2Streamer> Streamer)
    {
        auto Handler = Streamer->GetInputHandler().Pin();
        if (!Handler) return;
        Handler->RegisterMessageHandler(TEXT("Command"), [](FString,FMemoryReader){});
        Handler->RegisterMessageHandler(TEXT("UIInteraction"), [Weak=TWeakObjectPtr<AStreamDemoMode>(this)](FString,FMemoryReader Ar)
        {
            if (Ar.TotalSize()<2 || Ar.TotalSize()>1026) return;
            uint16 Length = 0;
            Ar << Length;
            if (!Length || Ar.TotalSize()!=2+Length*2) return;
            FString Payload;
            Payload.GetCharArray().SetNumZeroed(Length+1);
            Ar.Serialize(Payload.GetCharArray().GetData(),Length*2);
            AsyncTask(ENamedThreads::GameThread,[Weak,Payload]()
            {
                if (Weak.IsValid()) Weak->HandleInput(Payload);
            });
        });
        bBound = true;
    });
}

void AStreamDemoMode::HandleInput(const FString& Payload)
{
    TSharedPtr<FJsonObject> Data;
    FString Op;
    if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Payload),Data) ||
        !Data.IsValid() || !Data->TryGetStringField(TEXT("op"),Op)) return;
    if (Op == TEXT("orbit")) bOrbit = true;
    else if (Op == TEXT("pause")) bOrbit = false;
    else if (Op == TEXT("reset")) { bOrbit = false; Angle = 0.; Distance = 1250.; }
    else if (Op == TEXT("near")) Distance = FMath::Max(800.,Distance-100.);
    else if (Op == TEXT("far")) Distance = FMath::Min(2200.,Distance+100.);
    else if (Op == TEXT("left") || Op == TEXT("right"))
    {
        bOrbit = false;
        Angle += Op == TEXT("left") ? -.2 : .2;
    }
    else return;
    Runtime.CameraMoved();
    PositionCamera();
}

void AStreamDemoMode::Tick(float DeltaSeconds)
{
    Super::Tick(DeltaSeconds);
    BindStream();
    if (bOrbit)
    {
        Angle += FMath::Min(DeltaSeconds,.1f)*.18;
        PositionCamera();
        Runtime.CameraMoved();
    }
    Runtime.Tick(bBound && IsValid(Camera) && IsValid(Cube));
}
