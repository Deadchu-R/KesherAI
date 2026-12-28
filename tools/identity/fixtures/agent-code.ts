/** Golden cases for agent/code_intel.rs and unreal_check.rs (K118), on a made-up project in a temporary folder. */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkerFor, codeMap, findAssets, findSymbol, problemsFrom, symbolsWithLines } from "../../../packages/agent/src/code-intel.js";
import { checkUnrealFolder, unrealCppProblems } from "../../../packages/agent/src/unreal-cpp-check.js";
import { writeGolden } from "../golden.mjs";

async function main(): Promise<void> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  const code: Array<[string, string]> = [
    [".cs", "public sealed class Player : Mono\n{\n  private void Update() {\n  public static List<int> Make (int a)\n  if (x) {\n  // class Not\n    internal struct Inner\n  record Point\n  public Player(int hp)\n"],
    [".ts", "export default abstract class Base {\n  async function load() {\nexport const value = 1;\n  render(a): void {\n  static create() {\n  if (a) {\n  return foo(b)\n  staticThing() {\nexport type Id = string;\nexport async function no()\n"],
    [".cpp", "class GAME_API AHero : public ACharacter\nenum class EState\nnamespace util {\nvoid AHero::Tick(float D)\n  virtual int32 Get() const override {\n  UFUNCTION(BlueprintCallable) void Fire();\n  static FString* Name(int a)\n  A::B::c()\n  x = call(1);\n"],
    [".py", "class A:\n    def run(self):\n    async def go():\n# def no\n"], [".go", "func (s *Server) Start() {\ntype Conf struct {\nfunc main() {\n"],
    [".rs", "pub fn new() -> Self {\nstruct Point;\nimpl Point {\n    mod tests {\n"], [".java", "public final class Main {\n  private static int[] sizes(String s) {\n"],
    [".gd", "class_name Door\nfunc _ready():\nsignal opened\n"], [".verse", "hero := class(creative_device):\n  Run<override>()<suspends>:void=\n  Ids<public> := module:\n  Add(X:int):int = X\n"], [".txt", "class X"],
  ];
  for (const [ext, text] of code) add("symbols", [ext, text], Object.values(symbolsWithLines(text, ext)));
  const files: Array<[string, string]> = [
    ["src/health.ts", "export class Health {\n  damage(n): void {\n  }\n}\nexport function heal() {\n}\n"], ["src/player.ts", "import { Health } from './health';\nconst h = new Health(); heal(); h.damage(1);\n"],
    ["src/Zeta.cs", "public class Zeta { }\n// uses Health\n"], ["app.min.js", "function hidden() {}\n"], ["node_modules/x/i.ts", "export class No {}\n"],
    ["Assets/Player.prefab", ""], ["Assets/Art/Stone.mat", ""], ["Assets/Art/Main.unity", ""], ["Assets/b.mat", ""], ["Content/BP_Door.uasset", ""], ["Content/SM_Rock.uasset", ""],
    ["Source/HealthComponent.h", '#pragma once\n#include "CoreMinimal.h"\n\n#include "Wrong.generated.h"\n\n#include "UInventory.h"\nDECLARE_DYNAMIC_DELEGATE(FOnHit);\nUCLASS()\nclass GAME_API HealthComp : public UActorComponent\n{\n  UPROPERTY(BlueprintAssignable) FOnHit OnHit;\n  void f() { OnHit.Broadcast(); IsPendingKill(); GetComponentByClass(UMesh::StaticClass()); }\n  FOnHit Other;\n};\n'],
    ["Source/Inventory.h", "USTRUCT()\nstruct FItem { int x; };\nUCLASS()\nclass Hero : public ACharacter { GENERATED_BODY() };\n"],
  ];
  const root = await mkdtemp(join(tmpdir(), "kc-"));
  for (const [name, text] of files) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  add("files", files, null);
  for (const [query, budget] of [["", 8000], ["player zeta", 8000], ["", 60]] as const) add("map", [query, budget], await codeMap(root, ".", budget, query));
  for (const name of ["Health", "heal()", "damage", "nothing", "CoreMinimal", ""]) add("symbol", name, await findSymbol(root, name));
  for (const query of ["", "player prefab", "material", "bp_door", "zzz"]) add("assets", query, await findAssets(root, query));
  add("unreal", null, await checkUnrealFolder(root));
  const two = { "a/B.h": "UCLASS()\nclass B : public UObject {};\n", "a/C.cpp": '  #include "Missing.h"\n' };
  add("problems", two, unrealCppProblems(two, new Set(["b.h"])));
  await rm(root, { recursive: true, force: true });
  for (const top of [["tsconfig.json"], ["a.sln", "b.csproj"], ["B.CSPROJ"], ["compile_commands.json"], ["Cargo.toml"], ["go.mod"], ["x.py"], ["readme.md"], ["a $(echo marker).sln"], ["d 'one'.csproj"], ["-b.sln"]]) add("checker", top, checkerFor("/nowhere", top));
  const out = "src/a.ts(3,4): error TS1: bad\nsrc/a.ts(3,4): error TS1: bad\r\nlib/b.rs:9:1: warning: unused\nerror: no place\nerrors in c.py:1\n  x.h:2 Error here\n";
  add("lines", out, Object.values(problemsFrom(out)));
  writeGolden("agent-code", cases);
}
void main();
