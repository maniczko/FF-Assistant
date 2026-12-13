# Premium widget: preview status

Baseline: imported v0.8.2 d58734a39ba51afdd6e43b3a11548d7850713abd. No merge to main.

Decision: retain the existing Windows PowerShell 5.1/WinForms host. A separate WPF UI would make rich Markdown, layout, and high-DPI styling easier, but requires a new runtime, IPC, packaging and lifecycle/security review. The existing widget can be improved without replacing Node, the session protocol or guard. This is a pragmatic preview decision, not approval of a permanent architecture. Windows 10/11 compatibility is intended; only the available Windows host has been tested.

DEC-11 is open. No automatic hiding is implemented. The widget can be manually pinned or unpinned; only position coordinates are persisted. The existing explicitly opted-in Live backend is unchanged.

Implemented: dark compact borderless rounded widget, command label, wrapping and scrolling, copy current hint, pin, close, larger read-only view of the exact same available short answer, progress and selected error/stale messages. The backend supplies only shortAnswer, so the larger view is not a structured report and does not fabricate sections, render Markdown, or make another API call. The larger window is closed when its answer is invalidated.

Quality gate failed: while a separate control in the same WinForms process had focus, hiding and showing the popup transferred WinForms focus to it at iteration 0. ShowWithoutActivation and WS_EX_NOACTIVATE are present, but this test demonstrates they are not sufficient for the tested scenario. Do not claim focus preservation or release as a finished feature. Further tests in external applications and correction are required. Real keyboard/Logitech, multiple monitors, DPI 100/125/150/200, cross-monitor placement, and full external-app focus tests were not run.

The GUI smoke uses synthetic demo data only. It checks displayed response, English/French/Polish Unicode and scrolling, pin, same-answer expanded window and close. It does not exercise the real clipboard, live Fireflies, or OpenAI. One synthetic success screenshot was captured; other states have not been visually verified. The accepted reference image was not available for direct pixel-by-pixel visual comparison in this environment.

## Focus follow-up — 23 November 2026

Experimental local change: prepare the window once at application startup with zero opacity, then use native ShowWindow(SW_SHOWNA) and hide without re-entering WinForms Show(). In ci/test-premium-gui.ps1 the input retains focus on the first synthetic hint and through 20 hide/show iterations in the same process. The result remains synthetic; AppendText is not keyboard input. Pin, same-result view and close pass in that smoke test. The code is not a published build.

Limitations: initialization itself occurs at startup and may transiently affect focus; no external-process keyboard input, actual mouse interaction, clipboard, DPI, multi-monitor or live OpenAI/Fireflies run has passed. A real OpenAI request attempted from this execution environment failed during DNS lookup (ENOTFOUND), before receiving a response. The live Fireflies/OpenAI mode still requires Fireflies credentials, meeting ID and a current local budget/pricing configuration. Keep release gate open.

Additional checks: the synthetic test now verifies the prepared window is initially hidden and can be reopened and closed a second time. The demo launcher passed its offline preflight. An attempted interactive run did not expose its test window to the desktop automation inventory, so no cross-process physical-keyboard or mouse claim is made.

## Follow-up — modal dialog controls and error states

User reported that Close did not work in the OpenAI preview. Reproduced with the application's modal ShowDialog: the already-prepared popup was disabled by WinForms. Popup preparation is now deferred until after the modal main window is shown. The new modal test checks native IsWindowEnabled and BM_CLICK messages for pin, full-result and close. This is not a physical mouse or multi-monitor test. Client authorization rejection and timeout now produce distinct sanitized UI messages; other failures remain generic. Do not mark FF-077 or FF-086 done: physical mouse/keyboard, real clipboard, all required widget states, and Fireflies live remain unverified. User supplied a screenshot showing a real-API-test-mode answer; backend billing and meeting transcription were not independently verified.
