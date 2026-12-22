import type { FastifyInstance } from "fastify";
import { readResult, type UnityCli } from "../unity-cli.js";
import { csString } from "../unity-tools.js";

/**
 * Registers a fixed Unity selection operation scoped to the conversation's project.
 *
 * @param app - The server.
 * @param unity - The Unity CLI for the open editor.
 * @param workspace - Resolves a conversation to its workspace.
 */
export async function sceneSelectionRoutes(
  app: FastifyInstance,
  unity: Pick<UnityCli, "cliReady">,
  workspace: (conversation: string) => string | undefined,
): Promise<void> {
  app.post<{ Params: { id: string }; Body: { scene?: string; object?: string } }>(
    "/api/conversations/:id/scene-selection",
    async (req, reply) => {
      const { scene, object } = req.body ?? {};
      if ((scene !== undefined && (typeof scene !== "string" || !/^Assets\/[^\r\n]{1,500}\.unity$/i.test(scene))) ||
          typeof object !== "string" || !object.trim() || object.length > 500) {
        return reply.code(400).send({ error: "invalid-selection" });
      }
      const project = workspace(req.params.id);
      if (!project) return reply.code(404).send({ error: "project-unavailable" });
      const code = `
var scene = UnityEngine.SceneManagement.SceneManager.${scene ? `GetSceneByPath(${csString(scene)})` : "GetActiveScene()"};
if (!scene.IsValid() || !scene.isLoaded) return "scene-unavailable";
var target = ${csString(object)};
int id = 0;
var byId = target.StartsWith("#") && int.TryParse(target.Substring(1), out id);
UnityEngine.GameObject found = null;
foreach (var root in scene.GetRootGameObjects()) {
    foreach (var child in root.GetComponentsInChildren<UnityEngine.Transform>(true)) {
        if (byId) {
            if (child.gameObject.GetInstanceID() != id) continue;
        } else {
            var path = child.name;
            for (var parent = child.parent; parent != null; parent = parent.parent) path = parent.name + "/" + path;
            if (target != path && (target.Contains("/") || target != child.name)) continue;
        }
        if (found != null) return "object-ambiguous";
        found = child.gameObject;
    }
}
if (found == null) return "object-unavailable";
UnityEditor.Selection.activeGameObject = found;
UnityEditor.EditorGUIUtility.PingObject(found);
return "selected";`;
      try {
        const result = await unity.cliReady(["command", "script", "eval", "--project-path", project, "--result-only", "--", code], 15_000);
        return { selected: result.trim() === "selected" || readResult(result) === "selected" };
      } catch {
        return reply.code(409).send({ error: "editor-unavailable" });
      }
    },
  );
}
