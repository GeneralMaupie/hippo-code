import type {
  BotEgressPolicy,
  BotGuardRule,
  BotSpec,
  BotVmMode,
  GuardAction,
  TrustLevel,
} from "@hippo/factory/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import {
  GUARD_ACTION_OPTIONS,
  TRUST_LEVEL_OPTIONS,
  VM_EGRESS_OPTIONS,
  VM_MODE_OPTIONS,
  createDefaultBotSpec,
} from "./factoryApi";

function slugifyBotId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parseCsvList(raw: string): ReadonlyArray<string> {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parsePositiveInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function BotEditorForm({
  initialBot,
  isCreating,
  saving,
  onSave,
  onDelete,
}: {
  readonly initialBot: BotSpec;
  readonly isCreating: boolean;
  readonly saving: boolean;
  readonly onSave: (bot: BotSpec, isCreating: boolean) => Promise<void>;
  readonly onDelete: (botId: string) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();

  const [id, setId] = useState(initialBot.id);
  const [idTouched, setIdTouched] = useState(!isCreating);
  const [name, setName] = useState(initialBot.name);
  const [role, setRole] = useState(initialBot.role);
  const [description, setDescription] = useState(initialBot.description);
  const [enabled, setEnabled] = useState(initialBot.enabled);
  const [trustLevel, setTrustLevel] = useState<TrustLevel>(initialBot.trustLevel);
  const [vmMode, setVmMode] = useState<BotVmMode>(initialBot.vm.mode);
  const [egressPolicy, setEgressPolicy] = useState<BotEgressPolicy>(initialBot.vm.egressPolicy);
  const [persistBrowserProfile, setPersistBrowserProfile] = useState(
    initialBot.vm.persistBrowserProfile,
  );
  const [cpus, setCpus] = useState(String(initialBot.vm.cpus ?? 2));
  const [memoryMb, setMemoryMb] = useState(String(initialBot.vm.memoryMb ?? 2048));
  const [idleStopMinutes, setIdleStopMinutes] = useState(
    String(initialBot.vm.idleStopMinutes ?? 15),
  );
  const [defaultModel, setDefaultModel] = useState(initialBot.modelRouting.default);
  const [skillsText, setSkillsText] = useState(initialBot.skills.join(", "));
  const [workflowName, setWorkflowName] = useState(initialBot.workflowName ?? "");
  const [defaultProject, setDefaultProject] = useState(initialBot.defaultProject ?? "");
  const [systemPrompt, setSystemPrompt] = useState(initialBot.systemPrompt);
  const [canProposeWorkflows, setCanProposeWorkflows] = useState(
    initialBot.permissions.canProposeWorkflows,
  );
  const [maxConcurrentRuns, setMaxConcurrentRuns] = useState(
    String(initialBot.permissions.maxConcurrentRuns),
  );
  const [maxRetriesPerTask, setMaxRetriesPerTask] = useState(
    String(initialBot.permissions.maxRetriesPerTask),
  );
  const [guardRuleEntries, setGuardRuleEntries] = useState<
    ReadonlyArray<{ readonly key: string; readonly rule: BotGuardRule }>
  >(() =>
    initialBot.guardRules.map((rule, index) => ({
      key: `${rule.id}-${index}`,
      rule,
    })),
  );
  const [nextGuardRuleSeq, setNextGuardRuleSeq] = useState(initialBot.guardRules.length + 1);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const selectedTrustOption = TRUST_LEVEL_OPTIONS.find((option) => option.value === trustLevel);
  const selectedVmModeOption = VM_MODE_OPTIONS.find((option) => option.value === vmMode);
  const selectedEgressOption = VM_EGRESS_OPTIONS.find((option) => option.value === egressPolicy);

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (isCreating && !idTouched) {
      setId(slugifyBotId(nextName));
    }
  };

  const handleAddGuardRule = () => {
    const seq = nextGuardRuleSeq;
    setNextGuardRuleSeq(seq + 1);
    setGuardRuleEntries([
      ...guardRuleEntries,
      {
        key: `rule-entry-${seq}`,
        rule: {
          id: `rule-${seq}`,
          pattern: "shell:*",
          action: "ask",
          reason: "",
        },
      },
    ]);
  };

  const handleUpdateGuardRule = (key: string, patch: Partial<BotGuardRule>) => {
    setGuardRuleEntries(
      guardRuleEntries.map((entry) =>
        entry.key === key ? { ...entry, rule: { ...entry.rule, ...patch } } : entry,
      ),
    );
  };

  const handleRemoveGuardRule = (key: string) => {
    setGuardRuleEntries(guardRuleEntries.filter((entry) => entry.key !== key));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const resolvedId = slugifyBotId(id);
    if (!resolvedId || !name.trim() || !role.trim() || !defaultModel.trim()) {
      setValidationError(gt`Bot ID, name, role, and default model are required.`);
      return;
    }
    setValidationError(null);

    const parsedCpus = Number.parseFloat(cpus);
    const cleanedRules = guardRuleEntries
      .map(({ rule }, index) => ({
        ...rule,
        id: rule.id.trim() || `rule-${index + 1}`,
        pattern: rule.pattern.trim(),
        reason: rule.reason.trim() || gt`Operator approval required`,
      }))
      .filter((rule) => rule.pattern.length > 0);

    const nextSpec: BotSpec = {
      ...initialBot,
      id: resolvedId,
      name: name.trim(),
      role: role.trim(),
      description: description.trim(),
      enabled,
      systemPrompt: systemPrompt.trim(),
      skills: parseCsvList(skillsText),
      modelRouting: {
        ...initialBot.modelRouting,
        default: defaultModel.trim(),
      },
      vm: {
        ...initialBot.vm,
        mode: vmMode,
        cpus: Number.isFinite(parsedCpus) && parsedCpus > 0 ? parsedCpus : 2,
        memoryMb: parsePositiveInt(memoryMb, 2048),
        idleStopMinutes: parsePositiveInt(idleStopMinutes, 15),
        persistBrowserProfile,
        egressPolicy,
      },
      trustLevel,
      permissions: {
        ...initialBot.permissions,
        canProposeWorkflows,
        maxConcurrentRuns: parsePositiveInt(maxConcurrentRuns, 2),
        maxRetriesPerTask: parsePositiveInt(maxRetriesPerTask, 3),
      },
      guardRules: cleanedRules,
      ...(workflowName.trim() ? { workflowName: workflowName.trim() } : {}),
      ...(defaultProject.trim() ? { defaultProject: defaultProject.trim() } : {}),
    };

    void onSave(nextSpec, isCreating);
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>
          {isCreating ? <T>Create Factory Bot</T> : <T>Edit Factory Bot</T>}
        </DialogTitle>
        <DialogDescription>
          <T>
            Configure the bot identity, isolated VM runtime, trust autonomy level, and guard rules.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {validationError ? (
          <Alert variant="error">
            <AlertDescription>{validationError}</AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-name">
              <T>Name</T>
            </Label>
            <Input
              id="hippo-bot-name"
              value={name}
              placeholder={gt`Benny Triage`}
              onValueChange={handleNameChange}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-id">
              <T>Bot ID</T>
            </Label>
            <Input
              id="hippo-bot-id"
              font="mono"
              value={id}
              disabled={!isCreating}
              placeholder={gt`benny-triage`}
              onValueChange={(value) => {
                setIdTouched(true);
                setId(value);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-role">
              <T>Role</T>
            </Label>
            <Input
              id="hippo-bot-role"
              value={role}
              placeholder={gt`Intake & Bug Triage`}
              onValueChange={setRole}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-model">
              <T>Default Model</T>
            </Label>
            <Input
              id="hippo-bot-model"
              font="mono"
              value={defaultModel}
              placeholder={gt`claude:claude-sonnet-4-5`}
              onValueChange={setDefaultModel}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hippo-bot-description">
            <T>Description</T>
          </Label>
          <Input
            id="hippo-bot-description"
            value={description}
            placeholder={gt`Reproduces incoming bug reports in an isolated browser VM.`}
            onValueChange={setDescription}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label>
              <T>Trust Level</T>
            </Label>
            <Select
              value={trustLevel}
              onValueChange={(value) => {
                if (value !== null) setTrustLevel(value);
              }}
            >
              <SelectTrigger aria-label={gt`Trust Level`}>
                <SelectValue>
                  {selectedTrustOption ? m(selectedTrustOption.label) : trustLevel}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {TRUST_LEVEL_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>
              <T>VM Mode</T>
            </Label>
            <Select
              value={vmMode}
              onValueChange={(value) => {
                if (value !== null) setVmMode(value);
              }}
            >
              <SelectTrigger aria-label={gt`VM Mode`}>
                <SelectValue>
                  {selectedVmModeOption ? m(selectedVmModeOption.label) : vmMode}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {VM_MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>
              <T>Network Egress</T>
            </Label>
            <Select
              value={egressPolicy}
              onValueChange={(value) => {
                if (value !== null) setEgressPolicy(value);
              }}
            >
              <SelectTrigger aria-label={gt`Network Egress`}>
                <SelectValue>
                  {selectedEgressOption ? m(selectedEgressOption.label) : egressPolicy}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {VM_EGRESS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-cpus">
              <T>VM CPUs</T>
            </Label>
            <Input id="hippo-bot-cpus" type="number" value={cpus} onValueChange={setCpus} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-memory">
              <T>VM Memory (MB)</T>
            </Label>
            <Input
              id="hippo-bot-memory"
              type="number"
              value={memoryMb}
              onValueChange={setMemoryMb}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-idle">
              <T>Idle Stop (min)</T>
            </Label>
            <Input
              id="hippo-bot-idle"
              type="number"
              value={idleStopMinutes}
              onValueChange={setIdleStopMinutes}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-skills">
              <T>Skills (comma-separated)</T>
            </Label>
            <Input
              id="hippo-bot-skills"
              font="mono"
              value={skillsText}
              placeholder={gt`poteto-mode, how, why`}
              onValueChange={setSkillsText}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-workflow">
              <T>Workflow Name</T>
            </Label>
            <Input
              id="hippo-bot-workflow"
              font="mono"
              value={workflowName}
              placeholder={gt`hippo-benny-triage`}
              onValueChange={setWorkflowName}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hippo-bot-project">
              <T>Default Project</T>
            </Label>
            <Input
              id="hippo-bot-project"
              font="mono"
              value={defaultProject}
              placeholder={gt`default`}
              onValueChange={setDefaultProject}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hippo-bot-concurrent">
                <T>Max Runs</T>
              </Label>
              <Input
                id="hippo-bot-concurrent"
                type="number"
                value={maxConcurrentRuns}
                onValueChange={setMaxConcurrentRuns}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hippo-bot-retries">
                <T>Max Retries</T>
              </Label>
              <Input
                id="hippo-bot-retries"
                type="number"
                value={maxRetriesPerTask}
                onValueChange={setMaxRetriesPerTask}
              />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hippo-bot-prompt">
            <T>System Prompt</T>
          </Label>
          <Textarea
            id="hippo-bot-prompt"
            rows={3}
            value={systemPrompt}
            placeholder={gt`Investigate root cause first. Attach Playwright verification evidence before marking ready.`}
            onChange={(event) => setSystemPrompt(event.target.value)}
          />
        </div>

        <div className="flex flex-wrap gap-6 rounded-lg border border-border bg-muted/30 p-3">
          <div className="flex items-center gap-2">
            <Switch
              id="hippo-bot-enabled"
              checked={enabled}
              onCheckedChange={(checked) => setEnabled(Boolean(checked))}
            />
            <Label htmlFor="hippo-bot-enabled">
              <T>Enabled</T>
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="hippo-bot-persist-browser"
              checked={persistBrowserProfile}
              onCheckedChange={(checked) => setPersistBrowserProfile(Boolean(checked))}
            />
            <Label htmlFor="hippo-bot-persist-browser">
              <T>Persist browser profile</T>
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="hippo-bot-propose-workflows"
              checked={canProposeWorkflows}
              onCheckedChange={(checked) => setCanProposeWorkflows(Boolean(checked))}
            />
            <Label htmlFor="hippo-bot-propose-workflows">
              <T>Can propose workflows</T>
            </Label>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label>
              <T>Guard Rules</T>
            </Label>
            <Button size="xs" variant="outline" onClick={handleAddGuardRule}>
              <PlusIcon aria-hidden="true" />
              <span>
                <T>Add Rule</T>
              </span>
            </Button>
          </div>
          {guardRuleEntries.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No custom guard rules configured for this bot.</T>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {guardRuleEntries.map(({ key, rule }) => {
                const actionOption = GUARD_ACTION_OPTIONS.find(
                  (option) => option.value === rule.action,
                );
                return (
                  <div
                    key={key}
                    className="grid grid-cols-1 gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-12 sm:items-center"
                  >
                    <div className="sm:col-span-4">
                      <Input
                        size="sm"
                        font="mono"
                        aria-label={gt`Guard pattern`}
                        placeholder={gt`shell:git push --force*`}
                        value={rule.pattern}
                        onValueChange={(value) => handleUpdateGuardRule(key, { pattern: value })}
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <Select
                        value={rule.action}
                        onValueChange={(value) => {
                          if (value !== null) {
                            handleUpdateGuardRule(key, { action: value as GuardAction });
                          }
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt`Guard action`}>
                          <SelectValue>
                            {actionOption ? m(actionOption.label) : rule.action}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {GUARD_ACTION_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {m(option.label)}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="sm:col-span-4">
                      <Input
                        size="sm"
                        aria-label={gt`Guard reason`}
                        placeholder={gt`Human sign-off required`}
                        value={rule.reason}
                        onValueChange={(value) => handleUpdateGuardRule(key, { reason: value })}
                      />
                    </div>
                    <div className="flex justify-end sm:col-span-1">
                      <Button
                        size="icon-sm"
                        variant="ghost-destructive"
                        aria-label={gt`Remove guard rule`}
                        onClick={() => handleRemoveGuardRule(key)}
                      >
                        <Trash2Icon aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogPanel>

      <DialogFooter>
        {!isCreating ? (
          <div className="mr-auto flex items-center gap-2">
            {confirmDelete ? (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={saving}
                  onClick={() => void onDelete(initialBot.id)}
                >
                  <T>Confirm Delete</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => setConfirmDelete(false)}
                >
                  <T>Cancel</T>
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2Icon aria-hidden="true" />
                <span>
                  <T>Delete Bot</T>
                </span>
              </Button>
            )}
          </div>
        ) : null}

        <DialogClose render={<Button size="sm" variant="outline" disabled={saving} />}>
          <T>Cancel</T>
        </DialogClose>
        <Button size="sm" type="submit" disabled={saving}>
          {saving ? <T>Saving...</T> : isCreating ? <T>Create Bot</T> : <T>Save Changes</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function BotEditorDialog({
  open,
  bot,
  saving,
  onOpenChange,
  onSave,
  onDelete,
}: {
  readonly open: boolean;
  readonly bot: BotSpec | null;
  readonly saving: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (bot: BotSpec, isCreating: boolean) => Promise<void>;
  readonly onDelete: (botId: string) => Promise<void>;
}) {
  const initialBot = bot ?? createDefaultBotSpec();
  const isCreating = bot === null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        {open ? (
          <BotEditorForm
            key={bot?.id ?? "new"}
            initialBot={initialBot}
            isCreating={isCreating}
            saving={saving}
            onSave={onSave}
            onDelete={onDelete}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
