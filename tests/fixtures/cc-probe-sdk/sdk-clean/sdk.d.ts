// Synthetic SDK declarations for the CC contract probe tests.

export declare type AsyncHookJSONOutput = {
    async: true;
    asyncTimeout?: number;
};

export declare type HookCallback = (input: HookInput, toolUseID: string | undefined, options: {
    signal: AbortSignal;
}) => Promise<HookJSONOutput>;

export declare type HookJSONOutput = AsyncHookJSONOutput | SyncHookJSONOutput;

export declare type HookPermissionDecision = 'allow' | 'deny' | 'ask';

/**
 * A comment that would derail a naive walk: an object {kind:'human'}, an
 * unbalanced brace {, and an apostrophe in can't.
 */
export declare type NotificationHookSpecificOutput = {
    hookEventName: 'Notification';
    additionalContext?: string;
};

export declare type PermissionRequestHookSpecificOutput = {
    hookEventName: 'PermissionRequest';
    decision: {
        behavior: 'allow';
        updatedInput?: Record<string, unknown>;
        updatedPermissions?: unknown[];
    } | {
        behavior: 'deny';
        message?: string;
    };
};

export declare type PostToolUseFailureHookSpecificOutput = {
    hookEventName: 'PostToolUseFailure';
    additionalContext?: string;
};

export declare type PostToolUseHookSpecificOutput = {
    hookEventName: 'PostToolUse';
    additionalContext?: string;
    /**
     * Untracked field: declared here, absent from KEY_EVENTS, never judged.
     */
    classifierContext?: string;
    updatedToolOutput?: unknown;
};

export declare type PreSkillShellCommandHookSpecificOutput = {
    hookEventName: 'PreSkillShellCommand';
    permissionDecision?: HookPermissionDecision;
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
};

export declare type PreToolUseHookSpecificOutput = {
    hookEventName: 'PreToolUse';
    permissionDecision?: HookPermissionDecision;
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
    additionalContext?: string;
};

/**
 * Hook-specific output for the Stop event. additionalContext is feedback.
 */
export declare type StopHookSpecificOutput = {
    hookEventName: 'Stop';
    additionalContext?: string;
};

export declare type SubagentStartHookSpecificOutput = {
    hookEventName: 'SubagentStart';
    additionalContext?: string;
};

export declare type SyncHookJSONOutput = {
    continue?: boolean;
    /**
     * Envelope comment with a brace { that never closes.
     */
    systemMessage?: string;
    hookSpecificOutput?: PreToolUseHookSpecificOutput | PostToolUseHookSpecificOutput | PostToolUseFailureHookSpecificOutput | StopHookSpecificOutput | SubagentStartHookSpecificOutput | NotificationHookSpecificOutput | PermissionRequestHookSpecificOutput | PreSkillShellCommandHookSpecificOutput;
};
