/* ==========================================================================
   BriefAI — Text Summarizer Client Logic
   ========================================================================== */

(() => {
    "use strict";

    const MAX_TOKENS = 512;
    const HISTORY_KEY = "briefai_summary_history_v1";
    const MAX_HISTORY = 10;
    const HISTORY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours auto-expiry
    const READING_WPM = 220;

    // Sample dialogues & texts for one-click exploration
    const SAMPLES = {
        meeting: `Maya: Morning everyone! Let's do a quick check-in before Friday's beta launch.
David: The backend API endpoints are stable now, and average response time dropped from 420ms to 185ms after adding caching.
Priya: Great news! On the frontend, I finished the responsive redesign and dark mode support. One minor bug left on mobile Safari where the copy tooltip clips slightly—I'll patch that today.
Maya: Awesome. What about onboarding docs and QA?
Liam: I updated the quickstart guide with screenshots and ran the full regression suite. All 48 automated checks passed.
Maya: Perfect. Let's freeze features at 4 PM Thursday, push the final staging build, and meet at 10 AM Friday to verify launch readiness. Please post your sign-off notes in the #release channel.`,

        support: `Customer: Hi, I placed order #48219 three days ago for a mechanical keyboard, and the tracking page still says "label created".
Agent: Hi! Thanks for reaching out—I'm sorry about the delay. Let me pull up order #48219 right away.
Customer: Sure, I really need it before next Tuesday because I'm traveling for a conference.
Agent: I checked with our warehouse carrier and it looks like the parcel missed the initial scan during Monday's pickup. It actually departed yesterday evening and is scheduled to arrive this Saturday by 6 PM.
Customer: Oh, that's a relief! Can I also get an updated tracking link emailed to me?
Agent: Absolutely. I've refreshed the tracking link, sent it to your email on file, and added a $10 shipping credit to your account for the inconvenience. Is there anything else I can help with?
Customer: No, that covers everything. Thank you so much for sorting this out quickly!`,

        article: `Urban planners across Europe and Asia are increasingly adopting "15-minute city" principles to reduce traffic congestion and improve daily quality of life. The concept ensures that essential services—grocery stores, schools, clinics, parks, and transit stops—are accessible within a short walk or bike ride from every neighborhood. Early pilots in Paris and Barcelona replaced select parking lanes with shaded seating, protected bike paths, and small community plazas. Local merchants initially expressed concern about reduced car access, yet sales surveys six months later showed higher foot traffic and stronger weekend revenue. Researchers note that lasting success depends on affordable housing policies alongside street redesign so revitalized districts remain inclusive for long-term residents.`,

        study: `Neural attention mechanisms allow transformer models like T5 to weigh relationships between every word in a sequence simultaneously, rather than processing tokens strictly one by one like older recurrent networks. T5 frames every NLP task—translation, question answering, and summarization—as a unified text-to-text problem. During inference, beam search explores multiple candidate sentences at each step instead of greedily picking only the highest-probability next token, which produces more fluent and contextually faithful summaries. Setting early stopping prevents unnecessary trailing generation once all active beams emit an end-of-sequence marker.`
    };

    // DOM references
    const metaScheme = document.querySelector('meta[name="color-scheme"]');
    const themeToggle = document.getElementById("theme-toggle");
    const trySampleBtn = document.getElementById("try-sample-btn");
    const form = document.getElementById("summarization-form");
    const dialogueInput = document.getElementById("dialogue-input");
    const summarizeBtn = document.getElementById("summarize-btn");
    const clearBtn = document.getElementById("clear-btn");
    const fileUpload = document.getElementById("file-upload");
    const sampleChips = Array.from(document.querySelectorAll(".chip-btn[data-sample]"));

    const wordCountEl = document.getElementById("word-count");
    const charCountEl = document.getElementById("char-count");
    const tokenEstimateEl = document.getElementById("token-estimate");
    const tokenMeterFill = document.getElementById("token-meter-fill");
    const tokenWarning = document.getElementById("token-warning");

    const outputActions = document.getElementById("output-actions");
    const stateEmpty = document.getElementById("state-empty");
    const stateLoading = document.getElementById("state-loading");
    const stateResult = document.getElementById("state-result");
    const stateError = document.getElementById("state-error");

    const summaryText = document.getElementById("summary-text");
    const errorMessage = document.getElementById("error-message");
    const retryBtn = document.getElementById("retry-btn");
    const speakBtn = document.getElementById("speak-btn");
    const downloadBtn = document.getElementById("download-btn");

    const compressionBadge = document.getElementById("compression-badge");
    const compressionFill = document.getElementById("compression-fill");
    const insightOriginal = document.getElementById("insight-original");
    const insightSummary = document.getElementById("insight-summary");
    const insightSaved = document.getElementById("insight-saved");
    const insightLatency = document.getElementById("insight-latency");

    const historySectionList = document.getElementById("history-list");
    const historyEmpty = document.getElementById("history-empty");
    const historyCountBadge = document.getElementById("history-count-badge");
    const clearHistoryBtn = document.getElementById("clear-history-btn");

    let lastSubmittedText = "";
    let lastMessage = "";
    const copyTimers = new WeakMap();

    /* ----------------------------------------------------------------------
       Helpers
       ---------------------------------------------------------------------- */

    function countWords(text) {
        const trimmed = text.trim();
        return trimmed ? trimmed.split(/\s+/).length : 0;
    }

    function estimateTokens(text) {
        const trimmed = text.trim();
        if (!trimmed) return 0;
        // Practical heuristic for T5 SentencePiece (~1.3 tokens/word or ~chars/4)
        return Math.max(Math.round(countWords(trimmed) * 1.3), Math.round(trimmed.length / 4));
    }

    function formatRelativeTime(timestamp) {
        const seconds = Math.floor((Date.now() - timestamp) / 1000);
        if (seconds < 60) return "Just now";
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes}m ago`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours}h ago`;
        const days = Math.floor(hours / 24);
        return `${days}d ago`;
    }

    function setOutputState(state) {
        stateEmpty.hidden = state !== "empty";
        stateLoading.hidden = state !== "loading";
        stateResult.hidden = state !== "result";
        stateError.hidden = state !== "error";
        outputActions.hidden = state !== "result";

        if (state !== "result") {
            stopSpeaking();
        }
    }

    function setLoading(isLoading) {
        summarizeBtn.disabled = isLoading;
        summarizeBtn.classList.toggle("is-loading", isLoading);
        summarizeBtn.setAttribute("aria-busy", String(isLoading));
    }

    function updateInputStats() {
        const text = dialogueInput.value;
        const words = countWords(text);
        const chars = text.length;
        const tokens = estimateTokens(text);
        const pct = Math.min(100, (tokens / MAX_TOKENS) * 100);

        wordCountEl.textContent = `${words} ${words === 1 ? "word" : "words"}`;
        charCountEl.textContent = `${chars} ${chars === 1 ? "char" : "chars"}`;
        tokenEstimateEl.textContent = `~${tokens} / ${MAX_TOKENS} tokens`;

        tokenMeterFill.style.width = `${pct}%`;

        const isOver = tokens > MAX_TOKENS;
        const isNear = !isOver && tokens >= Math.round(MAX_TOKENS * 0.8);

        tokenMeterFill.classList.toggle("is-over", isOver);
        tokenMeterFill.classList.toggle("is-near", isNear);
        tokenEstimateEl.classList.toggle("is-over", isOver);
        tokenEstimateEl.classList.toggle("is-near", isNear);
        tokenWarning.hidden = !isOver;
    }

    function clearActiveSampleChip() {
        sampleChips.forEach((chip) => chip.classList.remove("is-active"));
    }

    function loadSample(sampleKey, shouldScroll = false) {
        const text = SAMPLES[sampleKey];
        if (!text) return;
        dialogueInput.value = text;
        updateInputStats();
        sampleChips.forEach((chip) => {
            chip.classList.toggle("is-active", chip.dataset.sample === sampleKey);
        });
        if (shouldScroll) {
            document.getElementById("studio").scrollIntoView({ behavior: "smooth", block: "start" });
            setTimeout(() => dialogueInput.focus({ preventScroll: true }), 250);
        } else {
            dialogueInput.focus({ preventScroll: true });
        }
    }

    /* ----------------------------------------------------------------------
       Theme Toggle (dark by default, synced with meta[name="color-scheme"])
       ---------------------------------------------------------------------- */

    function getCurrentRenderedScheme() {
        return metaScheme.content === "light" ? "light" : "dark";
    }

    function applyThemeFromStorage() {
        try {
            const stored = localStorage.getItem("color-scheme");
            metaScheme.content = stored === "light" || stored === "dark" ? stored : "dark";
        } catch {
            metaScheme.content = "dark";
        }
    }

    if (themeToggle && metaScheme) {
        themeToggle.addEventListener("click", () => {
            const target = getCurrentRenderedScheme() === "dark" ? "light" : "dark";
            metaScheme.content = target;

            try {
                localStorage.setItem("color-scheme", target);
            } catch {
                // Storage unavailable; theme still updates in memory
            }
        });

        window.addEventListener("storage", (event) => {
            if (event.key === "color-scheme") applyThemeFromStorage();
        });
    }

    /* ----------------------------------------------------------------------
       Copy Button (Invoker Commands + Fallback + VoiceOver Safeguard)
       ---------------------------------------------------------------------- */

    function legacyCopy(text) {
        const previousFocus = document.activeElement;
        const field = Object.assign(document.createElement("textarea"), { value: text });
        field.setAttribute("readonly", "");
        field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
        document.body.append(field);
        field.select();
        try {
            return document.execCommand("copy");
        } finally {
            field.remove();
            previousFocus?.focus({ preventScroll: true });
        }
    }

    function reportCopy(button, ok) {
        const tip = button.nextElementSibling;
        clearTimeout(copyTimers.get(button));
        button.removeAttribute("data-copied");
        button.removeAttribute("data-failed");

        let message = ok ? "Copied" : "Copy failed";
        if (message === lastMessage) message += "\u00A0";
        lastMessage = message;

        const labelEl = button.querySelector(".copy-label");
        if (labelEl) labelEl.textContent = ok ? "Copied!" : "Failed";

        if (tip) tip.textContent = "";
        void button.offsetWidth;
        button.setAttribute(ok ? "data-copied" : "data-failed", "");

        if (tip) {
            requestAnimationFrame(() => {
                tip.textContent = message;
            });
        }

        copyTimers.set(
            button,
            setTimeout(() => {
                button.removeAttribute("data-copied");
                button.removeAttribute("data-failed");
                if (tip) tip.textContent = "";
                if (labelEl) labelEl.textContent = "Copy";
            }, 2000)
        );
    }

    async function copyFromTarget(button, target) {
        if (!target) return;
        const text = target.matches("input, textarea") ? target.value : target.innerText.trim();
        if (!text) return;

        try {
            await navigator.clipboard.writeText(text);
            reportCopy(button, true);
        } catch {
            if (legacyCopy(text)) {
                reportCopy(button, true);
            } else {
                reportCopy(button, false);
            }
        }
    }

    // Use native Invoker Commands when supported, single fallback listener otherwise
    if ("CommandEvent" in window) {
        document.addEventListener(
            "command",
            (event) => {
                if (event.command.startsWith("--copy")) {
                    copyFromTarget(event.source, event.target);
                }
            },
            true
        );
    } else {
        document.addEventListener("click", (event) => {
            if (event.defaultPrevented) return;
            const button = event.target.closest('button[command^="--copy"]');
            if (!button) return;
            const target = document.getElementById(button.getAttribute("commandfor"));
            if (target) copyFromTarget(button, target);
        });
    }

    /* ----------------------------------------------------------------------
       Read Aloud (Web Speech API)
       ---------------------------------------------------------------------- */

    const supportsSpeech = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

    function stopSpeaking() {
        if (supportsSpeech) {
            window.speechSynthesis.cancel();
        }
        if (speakBtn) {
            speakBtn.classList.remove("is-speaking");
            const label = speakBtn.querySelector(".speak-label");
            if (label) label.textContent = "Listen";
            speakBtn.setAttribute("aria-label", "Read summary aloud");
        }
    }

    if (speakBtn) {
        if (!supportsSpeech) {
            speakBtn.hidden = true;
        } else {
            speakBtn.addEventListener("click", () => {
                if (window.speechSynthesis.speaking) {
                    stopSpeaking();
                    return;
                }
                const text = summaryText.innerText.trim();
                if (!text) return;

                const utterance = new SpeechSynthesisUtterance(text);
                utterance.rate = 0.98;
                utterance.onend = stopSpeaking;
                utterance.onerror = stopSpeaking;

                speakBtn.classList.add("is-speaking");
                const label = speakBtn.querySelector(".speak-label");
                if (label) label.textContent = "Stop";
                speakBtn.setAttribute("aria-label", "Stop reading summary");
                window.speechSynthesis.speak(utterance);
            });
        }
    }

    /* ----------------------------------------------------------------------
       Download Summary as .txt
       ---------------------------------------------------------------------- */

    if (downloadBtn) {
        downloadBtn.addEventListener("click", () => {
            const text = summaryText.innerText.trim();
            if (!text) return;

            const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `summary-${new Date().toISOString().slice(0, 10)}.txt`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        });
    }

    /* ----------------------------------------------------------------------
       Insights Display
       ---------------------------------------------------------------------- */

    function renderInsights(source, summary, elapsedSeconds) {
        const origWords = countWords(source);
        const sumWords = countWords(summary);
        const reduction = origWords > 0 ? Math.max(0, Math.round(((origWords - sumWords) / origWords) * 100)) : 0;
        const secondsSaved = Math.max(0, Math.round(((origWords - sumWords) / READING_WPM) * 60));

        compressionBadge.textContent = origWords > sumWords ? `${reduction}% shorter` : "Concise";
        insightOriginal.textContent = `${origWords} ${origWords === 1 ? "word" : "words"}`;
        insightSummary.textContent = `${sumWords} ${sumWords === 1 ? "word" : "words"}`;
        insightSaved.textContent = secondsSaved >= 60 ? `${Math.round(secondsSaved / 60)}m` : `${secondsSaved}s`;
        insightLatency.textContent = elapsedSeconds != null ? `${elapsedSeconds.toFixed(2)}s` : "—";

        // Animate bar fill on next frame
        compressionFill.style.width = "0%";
        requestAnimationFrame(() => {
            compressionFill.style.width = `${Math.max(6, reduction)}%`;
        });
    }

    /* ----------------------------------------------------------------------
       Local History Persistence
       ---------------------------------------------------------------------- */

    function readHistory() {
        try {
            const raw = localStorage.getItem(HISTORY_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(parsed)) return [];

            const now = Date.now();
            const validItems = parsed.filter(
                (item) => item && typeof item.createdAt === "number" && now - item.createdAt < HISTORY_TTL_MS
            );

            // Actually purge expired entries from localStorage
            if (validItems.length !== parsed.length) {
                if (validItems.length === 0) {
                    localStorage.removeItem(HISTORY_KEY);
                } else {
                    localStorage.setItem(HISTORY_KEY, JSON.stringify(validItems.slice(0, MAX_HISTORY)));
                }
            }

            return validItems;
        } catch {
            return [];
        }
    }

    function writeHistory(items) {
        try {
            if (items.length === 0) {
                localStorage.removeItem(HISTORY_KEY);
            } else {
                localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
            }
        } catch {
            // Storage full or unavailable
        }
    }

    function saveToHistory(source, summary, elapsedSeconds) {
        const items = readHistory();
        const origWords = countWords(source);
        const sumWords = countWords(summary);
        const reduction = origWords > 0 ? Math.max(0, Math.round(((origWords - sumWords) / origWords) * 100)) : 0;

        const entry = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            source,
            summary,
            reduction,
            elapsedSeconds,
            createdAt: Date.now()
        };

        items.unshift(entry);
        writeHistory(items);
        renderHistory();
    }

    function renderHistory() {
        const items = readHistory();

        if (items.length === 0) {
            historyEmpty.hidden = false;
            historySectionList.hidden = true;
            clearHistoryBtn.hidden = true;
            historyCountBadge.hidden = true;
            historySectionList.innerHTML = "";
            return;
        }

        historyEmpty.hidden = true;
        historySectionList.hidden = false;
        clearHistoryBtn.hidden = false;
        historyCountBadge.hidden = false;
        historyCountBadge.textContent = String(items.length);

        const fragment = document.createDocumentFragment();

        items.forEach((item) => {
            const card = document.createElement("article");
            card.className = "history-card";

            const top = document.createElement("div");
            top.className = "history-card-top";

            const time = document.createElement("span");
            time.className = "history-time";
            time.textContent = formatRelativeTime(item.createdAt);

            const badge = document.createElement("span");
            badge.className = "compression-badge";
            badge.textContent = `${item.reduction}% shorter`;

            top.append(time, badge);

            const sumEl = document.createElement("p");
            sumEl.className = "history-summary";
            sumEl.textContent = item.summary;

            const srcEl = document.createElement("p");
            srcEl.className = "history-source";
            srcEl.textContent = item.source;

            const actions = document.createElement("div");
            actions.className = "history-actions";

            const loadBtn = document.createElement("button");
            loadBtn.type = "button";
            loadBtn.className = "tool-btn";
            loadBtn.textContent = "Load";
            loadBtn.addEventListener("click", () => {
                clearActiveSampleChip();
                dialogueInput.value = item.source;
                updateInputStats();
                summaryText.textContent = item.summary;
                renderInsights(item.source, item.summary, item.elapsedSeconds ?? null);
                setOutputState("result");
                document.getElementById("studio").scrollIntoView({ behavior: "smooth", block: "start" });
            });

            const copyHistBtn = document.createElement("button");
            copyHistBtn.type = "button";
            copyHistBtn.className = "tool-btn";
            copyHistBtn.textContent = "Copy";
            copyHistBtn.addEventListener("click", async () => {
                try {
                    await navigator.clipboard.writeText(item.summary);
                    copyHistBtn.textContent = "Copied!";
                } catch {
                    copyHistBtn.textContent = legacyCopy(item.summary) ? "Copied!" : "Failed";
                }
                setTimeout(() => {
                    copyHistBtn.textContent = "Copy";
                }, 1500);
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "tool-btn";
            delBtn.textContent = "Delete";
            delBtn.style.marginInlineStart = "auto";
            delBtn.addEventListener("click", () => {
                const updated = readHistory().filter((h) => h.id !== item.id);
                writeHistory(updated);
                renderHistory();
            });

            actions.append(loadBtn, copyHistBtn, delBtn);
            card.append(top, sumEl, srcEl, actions);
            fragment.appendChild(card);
        });

        historySectionList.replaceChildren(fragment);
    }

    if (clearHistoryBtn) {
        clearHistoryBtn.addEventListener("click", () => {
            writeHistory([]);
            renderHistory();
        });
    }

    /* ----------------------------------------------------------------------
       API Summarization Request
       ---------------------------------------------------------------------- */

    async function runSummarization(dialogue) {
        lastSubmittedText = dialogue;
        setLoading(true);
        setOutputState("loading");

        const startTime = performance.now();

        try {
            const response = await fetch("/summarize/", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ dialogue })
            });

            if (!response.ok) {
                throw new Error(`Server responded with status ${response.status}`);
            }

            const data = await response.json();
            const summary = (data.summary || "").trim();
            const elapsedSeconds = (performance.now() - startTime) / 1000;

            if (!summary) {
                throw new Error("The model returned an empty summary.");
            }

            summaryText.textContent = summary;
            renderInsights(dialogue, summary, elapsedSeconds);
            setOutputState("result");
            saveToHistory(dialogue, summary, elapsedSeconds);
        } catch (err) {
            errorMessage.textContent = err?.message || "Unable to reach the summarization endpoint.";
            setOutputState("error");
        } finally {
            setLoading(false);
        }
    }

    /* ----------------------------------------------------------------------
       Event Bindings
       ---------------------------------------------------------------------- */

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        const dialogue = dialogueInput.value.trim();
        if (!dialogue) {
            dialogueInput.focus();
            return;
        }
        runSummarization(dialogue);
    });

    // Cmd/Ctrl + Enter shortcut (never conflicts with multiline Enter or IME conversion)
    dialogueInput.addEventListener("keydown", (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            if (event.isComposing || event.keyCode === 229) return;
            form.requestSubmit();
        }
    });

    dialogueInput.addEventListener("input", () => {
        clearActiveSampleChip();
        updateInputStats();
    });

    clearBtn.addEventListener("click", () => {
        dialogueInput.value = "";
        clearActiveSampleChip();
        updateInputStats();
        setOutputState("empty");
        dialogueInput.focus();
    });

    fileUpload.addEventListener("change", (event) => {
        const file = event.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === "string") {
                dialogueInput.value = reader.result.trim();
                clearActiveSampleChip();
                updateInputStats();
                dialogueInput.focus();
            }
        };
        reader.readAsText(file);
        fileUpload.value = "";
    });

    sampleChips.forEach((chip) => {
        chip.addEventListener("click", () => loadSample(chip.dataset.sample, false));
    });

    if (trySampleBtn) {
        trySampleBtn.addEventListener("click", () => loadSample("meeting", true));
    }

    if (retryBtn) {
        retryBtn.addEventListener("click", () => {
            const text = lastSubmittedText || dialogueInput.value.trim();
            if (text) runSummarization(text);
        });
    }

    window.addEventListener("beforeunload", stopSpeaking);

    // Periodically purge expired (>24h) history entries and refresh timestamps
    setInterval(renderHistory, 60 * 1000);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) renderHistory();
    });

    // Initialize UI
    updateInputStats();
    renderHistory();
    setOutputState("empty");
})();

