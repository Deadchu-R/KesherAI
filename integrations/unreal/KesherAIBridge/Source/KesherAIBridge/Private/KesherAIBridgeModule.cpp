// Copyright KesherAI contributors. Licensed under the Apache License, Version 2.0.

#include "KesherAIBridgeModule.h"

#include "Editor.h"
#include "IWebSocket.h"
#include "KesherDispatch.h"
#include "KesherGraph.h"
#include "KesherPlay.h"
#include "KesherPlayTest.h"
#include "KesherWidget.h"
#include "Misc/App.h"
#include "Misc/CoreDelegates.h"
#include "Misc/EngineVersion.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "FileHelpers.h"
#include "HAL/PlatformProcess.h"
#include "Modules/ModuleManager.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "WebSocketsModule.h"
#if WITH_LIVE_CODING
#include "ILiveCodingModule.h"
#endif

DEFINE_LOG_CATEGORY_STATIC(LogKesherAI, Log, All);

/** The plugin's version, sent to KesherAI so it can say when a newer one is out. */
static const TCHAR* BridgeVersion = TEXT("0.1.33");

/** The token KesherAI keeps for its editor plugins, in its data folder; empty when there is none. */
static FString EditorToken()
{
	FString Dir = FPlatformMisc::GetEnvironmentVariable(TEXT("KESHER_DATA_DIR"));
	if (Dir.IsEmpty())
	{
		const FString Home = FPlatformMisc::GetEnvironmentVariable(PLATFORM_WINDOWS ? TEXT("USERPROFILE") : TEXT("HOME"));
		if (Home.IsEmpty()) return FString();
		Dir = FPaths::Combine(Home, TEXT(".kesher"));
	}
	const FString Path = FPaths::Combine(Dir, TEXT("editor.token"));
	FString Token;
	if (!FPaths::FileExists(Path) || !FFileHelper::LoadFileToString(Token, *Path)) return FString();
	Token.TrimStartAndEndInline();
	return Token.Len() == 64 ? Token : FString();
}

void FKesherAIBridgeModule::StartupModule()
{
	// The module loads early (LoadingPhase Default) so the headless editor finds the KesherBridge commandlet; that
	// editor works from files and never connects to KesherAI as a second editor.
	if (IsRunningCommandlet()) return;
	FModuleManager::LoadModuleChecked<FWebSocketsModule>("WebSockets");
	TickHandle = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateRaw(this, &FKesherAIBridgeModule::Tick), 1.0f);
	// The editor exists only after the engine is up.
	EngineReadyHandle = FCoreDelegates::OnPostEngineInit.AddLambda([this]()
	{
		if (GEditor) CompiledHandle = GEditor->OnBlueprintCompiled().AddRaw(this, &FKesherAIBridgeModule::OnBlueprintCompiled);
		// Play In Editor: KesherAI frees the graphics card while the game plays and takes it back after.
		PlayStartHandle = FEditorDelegates::PreBeginPIE.AddRaw(this, &FKesherAIBridgeModule::OnPlayStarted);
		PlayEndHandle = FEditorDelegates::EndPIE.AddRaw(this, &FKesherAIBridgeModule::OnPlayEnded);
	});
}

void FKesherAIBridgeModule::ShutdownModule()
{
	FCoreDelegates::OnPostEngineInit.Remove(EngineReadyHandle);
	if (TickHandle.IsValid()) FTSTicker::GetCoreTicker().RemoveTicker(TickHandle);
	KesherPlay::Shutdown();
	KesherPlayTest::Shutdown();
	if (GEditor) GEditor->OnBlueprintCompiled().Remove(CompiledHandle);
	FEditorDelegates::PreBeginPIE.Remove(PlayStartHandle);
	FEditorDelegates::EndPIE.Remove(PlayEndHandle);
	if (Socket.IsValid())
	{
		Socket->OnClosed().Clear();
		Socket->Close();
		Socket.Reset();
	}
}

bool FKesherAIBridgeModule::Tick(float)
{
	const bool bConnected = Socket.IsValid() && Socket->IsConnected();
	if (!bConnected && !bConnecting && FPlatformTime::Seconds() >= NextTry) Connect();
	return true;
}

void FKesherAIBridgeModule::Connect()
{
	FString Port = FPlatformMisc::GetEnvironmentVariable(TEXT("KESHER_PORT"));
	if (Port.IsEmpty()) Port = TEXT("7420");
	const FString Url = FString::Printf(TEXT("ws://127.0.0.1:%s/api/unreal/ws"), *Port);
	bConnecting = true;
	TMap<FString, FString> Headers;
	const FString Token = EditorToken();
	if (!Token.IsEmpty()) Headers.Add(TEXT("x-kesher-editor"), Token);
	Socket = FWebSocketsModule::Get().CreateWebSocket(Url, TEXT(""), Headers);
	Socket->OnConnected().AddLambda([this]()
	{
		bConnecting = false;
		UE_LOG(LogKesherAI, Log, TEXT("Connected to KesherAI."));
		TSharedRef<FJsonObject> Hello = MakeShared<FJsonObject>();
		Hello->SetStringField(TEXT("event"), TEXT("hello"));
		Hello->SetStringField(TEXT("project"), FApp::GetProjectName());
		Hello->SetStringField(TEXT("engine"), FEngineVersion::Current().ToString(EVersionComponent::Patch));
		Hello->SetStringField(TEXT("bridge"), BridgeVersion);
		// Where the project is, so KesherAI's chat works on the project open in this editor.
		Hello->SetStringField(TEXT("projectFile"), FPaths::ConvertRelativePathToFull(FPaths::GetProjectFilePath()));
		// For the plugin's own update: KesherAI waits for this process to end before replacing the plugin's files.
		Hello->SetNumberField(TEXT("pid"), FPlatformProcess::GetCurrentProcessId());
		Send(Hello);
		// Connected while a game already plays (KesherAI was started after Play): say so.
		if (GEditor && GEditor->PlayWorld) SendPlay(true);
	});
	Socket->OnConnectionError().AddLambda([this](const FString&)
	{
		// KesherAI is not running: try again in a few seconds, quietly.
		bConnecting = false;
		NextTry = FPlatformTime::Seconds() + 5.0;
	});
	Socket->OnClosed().AddLambda([this](int32, const FString&, bool)
	{
		bConnecting = false;
		NextTry = FPlatformTime::Seconds() + 3.0;
	});
	Socket->OnMessage().AddRaw(this, &FKesherAIBridgeModule::OnMessage);
	Socket->Connect();
}

void FKesherAIBridgeModule::Send(const TSharedRef<FJsonObject>& Message)
{
	if (!Socket.IsValid() || !Socket->IsConnected()) return;
	FString Text;
	const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
	FJsonSerializer::Serialize(Message, Writer);
	Socket->Send(Text);
}

void FKesherAIBridgeModule::OnBlueprintCompiled()
{
	TSharedRef<FJsonObject> Event = MakeShared<FJsonObject>();
	Event->SetStringField(TEXT("event"), TEXT("changed"));
	Send(Event);
}

void FKesherAIBridgeModule::SendPlay(bool bOn)
{
	TSharedRef<FJsonObject> Event = MakeShared<FJsonObject>();
	Event->SetStringField(TEXT("event"), TEXT("play"));
	Event->SetBoolField(TEXT("on"), bOn);
	Send(Event);
}

void FKesherAIBridgeModule::OnPlayStarted(const bool /*bIsSimulating*/) { SendPlay(true); }

void FKesherAIBridgeModule::OnPlayEnded(const bool /*bIsSimulating*/) { SendPlay(false); }

void FKesherAIBridgeModule::OnMessage(const FString& Text)
{
	TSharedPtr<FJsonObject> In;
	const TSharedRef<TJsonReader<TCHAR>> Reader = TJsonReaderFactory<TCHAR>::Create(Text);
	if (!FJsonSerializer::Deserialize(Reader, In) || !In.IsValid()) return;
	FString Id;
	In->TryGetStringField(TEXT("id"), Id);
	TSharedRef<FJsonObject> Out = KesherDispatch::Answer(In, false);
	Out->SetStringField(TEXT("id"), Id);
	Send(Out);
}

IMPLEMENT_MODULE(FKesherAIBridgeModule, KesherAIBridge)
