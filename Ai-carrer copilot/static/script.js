/**
 * AI Career Copilot — script.js
 * Frontend logic for the Gemini AI-powered career platform.
 */

// ── App State ──────────────────────────────────────────────────────────────
const state = {
  parsed:        null,   // parsed resume object from the AI profile
  ats:           null,   // ATS score object
  skillGap:      null,   // skill gap result
  questions:     null,   // interview questions
  roadmap:       null,   // learning roadmap
  activeLevel:   'beginner',
  resumeContext: ''      // plain-text summary sent to chat
};

// ── DOM Refs ───────────────────────────────────────────────────────────────
const dropZone      = document.getElementById('drop-zone');
const resumeInput   = document.getElementById('resume-input');
const uploadSuccess = document.getElementById('upload-success');
const uploadLoader  = document.getElementById('upload-loader');
const hamburger     = document.getElementById('hamburger');
const navLinks      = document.getElementById('nav-links');
const analyseGapBtn = document.getElementById('analyse-gap-btn');
const roleSelect    = document.getElementById('role-select');
const downloadBtn   = document.getElementById('download-btn');
const chatInput     = document.getElementById('chat-input');
const chatSend      = document.getElementById('chat-send');
const chatMessages  = document.getElementById('chat-messages');

// ── Navbar hamburger ───────────────────────────────────────────────────────
function setMobileNav(open) {
  navLinks.classList.toggle('open', open);
  document.body.classList.toggle('nav-open', open);
  hamburger.classList.toggle('active', open);
  hamburger.setAttribute('aria-expanded', String(open));
}

if (hamburger && navLinks) {
  hamburger.setAttribute('aria-expanded', 'false');

  hamburger.addEventListener('click', (e) => {
    e.stopPropagation();
    setMobileNav(!navLinks.classList.contains('open'));
  });

  document.querySelectorAll('.nav-links a').forEach(a => {
    a.addEventListener('click', () => setMobileNav(false));
  });

  document.addEventListener('click', (e) => {
    if (
      navLinks.classList.contains('open') &&
      !navLinks.contains(e.target) &&
      !hamburger.contains(e.target)
    ) {
      setMobileNav(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setMobileNav(false);
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 640) setMobileNav(false);
  });
}

// ── Scroll: darken navbar ──────────────────────────────────────────────────
window.addEventListener('scroll', () => {
  document.getElementById('navbar').style.borderBottomColor =
    window.scrollY > 10 ? 'rgba(99,179,255,0.22)' : 'rgba(99,179,255,0.12)';
});

// ── Drag & Drop ────────────────────────────────────────────────────────────
dropZone.addEventListener('dragover',  e => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file) handleFileUpload(file);
});
dropZone.addEventListener('click', e => {
  if (!e.target.classList.contains('upload-btn')) resumeInput.click();
});
resumeInput.addEventListener('change', e => {
  if (e.target.files[0]) handleFileUpload(e.target.files[0]);
});

// ── Upload & Full Analysis Pipeline ───────────────────────────────────────
async function handleFileUpload(file) {
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    showToast('Only PDF files are supported.', 'error');
    return;
  }

  uploadLoader.classList.remove('hidden');
  uploadSuccess.classList.add('hidden');
  setLoaderText('AI is analysing your resume…');

  const formData = new FormData();
  formData.append('resume', file);

  try {
    const res  = await fetch('/upload', { method: 'POST', body: formData });
    const data = await res.json();

    if (!res.ok || data.error) throw new Error(data.error || 'Upload failed');

    // One Gemini call creates the reusable candidate profile.
    state.profileId  = data.profile_id;
    state.aiAnalysis = data.ai_analysis || null;
    state.parsed     = data.parsed;
    state.ats        = data.ats;
    state.skillGap   = null;
    state.questions  = null;
    state.roadmap    = null;

    state.resumeContext = buildResumeContext(data.parsed, data.ats);

    uploadSuccess.classList.remove('hidden');
    renderParsedSection();
    renderDashboard();

    ['parsed-section', 'dashboard', 'skill-gap-section',
     'interview-section', 'roadmap-section', 'download-section']
      .forEach(showSection);

    // Generate the personalized roadmap once after upload. The backend caches
    // it, so later roadmap requests for the same profile/role do not create
    // another Groq request.
    setLoaderText('Building your personalised roadmap…');
    try {
      await runRoadmap(roleSelect.value);
    } catch (roadmapErr) {
      console.warn('Roadmap generation failed:', roadmapErr);
      showToast('Resume analysis is ready, but the roadmap could not be generated yet.', 'error');
    }

    setLoaderText('Resume intelligence ready. Explore a feature below.');

  } catch (err) {
    showToast('Error: ' + err.message, 'error');
  } finally {
    uploadLoader.classList.add('hidden');
  }
}

function showSection(id) {
  document.getElementById(id)?.classList.remove('hidden');
}

function setLoaderText(text) {
  const p = uploadLoader.querySelector('p');
  if (p) p.textContent = text;
}

function buildResumeContext(parsed, ats) {
  return `
Name: ${parsed.name || 'Unknown'}
Skills: ${(parsed.skills || []).join(', ') || 'None listed'}
Education: ${(parsed.education || []).join(' | ') || 'Not found'}
Experience: ${(parsed.experience || []).join(' | ') || 'Not found'}
ATS Score: ${ats?.score ?? 'N/A'}/100
ATS Summary: ${ats?.summary ?? ''}
  `.trim();
}

// ── Render: Parsed Resume Cards ────────────────────────────────────────────
function renderParsedSection() {
  const { parsed } = state;
  const grid = document.getElementById('parsed-cards');
  grid.innerHTML = '';

  // Basic info cards
  [
    { label: 'Name',     value: parsed.name     || 'Not found', mono: false },
    { label: 'Email',    value: parsed.email    || 'Not found', mono: true  },
    { label: 'Phone',    value: parsed.phone    || 'Not found', mono: true  },
    { label: 'GitHub',   value: parsed.github   || 'Not found', mono: true  },
    { label: 'LinkedIn', value: parsed.linkedin || 'Not found', mono: true  },
  ].forEach(f => {
    const card = document.createElement('div');
    card.className = 'info-card';
    card.innerHTML = `
      <div class="info-card-label">${f.label}</div>
      <div class="info-card-value ${f.mono ? 'mono' : ''}">${esc(f.value)}</div>`;
    grid.appendChild(card);
  });

  // Skills tags (spans 2 columns)
  if (parsed.skills?.length) {
    const card = document.createElement('div');
    card.className = 'info-card';
    card.style.gridColumn = 'span 2';
    card.innerHTML = `
      <div class="info-card-label">Skills Detected by AI (${parsed.skills.length})</div>
      <div class="info-card-value">
        ${parsed.skills.map(s => `<span class="info-tag">${esc(s)}</span>`).join('')}
      </div>`;
    grid.appendChild(card);
  }

  // List cards
  [
    { label: 'Education',       items: parsed.education      },
    { label: 'Work Experience', items: parsed.experience     },
    { label: 'Projects',        items: parsed.projects       },
    { label: 'Certifications',  items: parsed.certifications },
  ].forEach(({ label, items }) => {
    if (!items?.length) return;
    const card = document.createElement('div');
    card.className = 'info-card';
    card.innerHTML = `
      <div class="info-card-label">${label}</div>
      <div class="info-card-value">
        ${items.map(s => `<div class="list-item">• ${esc(s)}</div>`).join('')}
      </div>`;
    grid.appendChild(card);
  });
}

// ── Render: Dashboard ──────────────────────────────────────────────────────
function renderDashboard() {
  const { ats } = state;
  const score = ats.score;

  // SVG gradient
  const svg = document.querySelector('.ats-ring');
  if (!svg.querySelector('defs')) {
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `
      <linearGradient id="ring-gradient" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#5b8fff"/>
        <stop offset="100%" stop-color="#a78bfa"/>
      </linearGradient>`;
    svg.prepend(defs);
  }

  // Animate ring
  const circumference = 2 * Math.PI * 52;
  const ringFill = document.getElementById('ring-fill');
  ringFill.style.strokeDasharray  = circumference;
  ringFill.style.strokeDashoffset = circumference;
  ringFill.setAttribute('stroke', 'url(#ring-gradient)');
  requestAnimationFrame(() => setTimeout(() => {
    ringFill.style.strokeDashoffset = circumference * (1 - score / 100);
  }, 100));

  // Animate number counter
  const numEl = document.getElementById('ats-number');
  let cur = 0;
  const step = score / 60;
  const iv = setInterval(() => {
    cur = Math.min(cur + step, score);
    numEl.textContent = Math.round(cur);
    if (cur >= score) clearInterval(iv);
  }, 16);

  // ATS list
  document.getElementById('ats-lists').innerHTML = [
    ...ats.strengths.map(s    => `<div class="ats-item pass">✓ ${esc(s)}</div>`),
    ...ats.improvements.map(s => `<div class="ats-item fail">✗ ${esc(s)}</div>`)
  ].join('');

  // ATS summary box
  if (ats.summary) {
    const summaryEl = document.getElementById('ats-summary');
    if (summaryEl) summaryEl.textContent = ats.summary;
  }

  // Strength label
  const label = score >= 80 ? 'Strong 💪' : score >= 60 ? 'Good ✅' :
                score >= 40 ? 'Fair 🔶'   : 'Needs Work ⚠️';
  document.getElementById('metric-strength').textContent = label;
  document.getElementById('metric-role').textContent     = roleSelect.value;
  document.getElementById('metric-missing').textContent  = '…';
  document.getElementById('metric-skill').textContent    = '…';
}

// ── Skill Gap ──────────────────────────────────────────────────────────────
async function runSkillGap(role) {
  role = (role || roleSelect.value || 'Software Developer').trim();

  if (!state.profileId || !state.parsed) {
    throw new Error('Please upload your resume first.');
  }

  const skills = Array.isArray(state.parsed.skills) ? state.parsed.skills : [];

  const res = await fetch('/skill-gap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profile_id: state.profileId,
      skills,
      role
    })
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok || data.error) {
    throw new Error(data.error || `Skill gap analysis failed (${res.status})`);
  }

  state.skillGap = {
    found: Array.isArray(data.found) ? data.found : [],
    missing: Array.isArray(data.missing) ? data.missing : [],
    priority_skills: Array.isArray(data.priority_skills) ? data.priority_skills : [],
    recommendations: Array.isArray(data.recommendations) ? data.recommendations : [],
    match_percentage: Number.isFinite(Number(data.match_percentage))
      ? Number(data.match_percentage)
      : 0,
    verdict: data.verdict || '',
    role: data.role || role
  };

  renderSkillGap(state.skillGap);

  document.getElementById('metric-skill').textContent =
    `${state.skillGap.match_percentage}%`;
  document.getElementById('metric-missing').textContent =
    state.skillGap.missing.length;
  document.getElementById('metric-role').textContent = role;

  return state.skillGap;
}

function renderSkillGap(data) {
  document.getElementById('skill-gap-results').classList.remove('hidden');

  const fill = document.getElementById('match-fill');
  const pct  = document.getElementById('match-pct');
  fill.style.width    = data.match_percentage + '%';
  pct.textContent     = data.match_percentage + '%';

  document.getElementById('skills-found').innerHTML =
    data.found.length
      ? data.found.map(s => `<span class="skill-tag">${esc(s)}</span>`).join('')
      : '<span class="empty-note">No matching skills found yet.</span>';

  document.getElementById('skills-missing').innerHTML =
    data.missing.length
      ? data.missing.map(s => `<span class="skill-tag">${esc(s)}</span>`).join('')
      : '<span class="empty-note" style="color:var(--green)">You have all required skills! 🎉</span>';

  // Show AI verdict
  const verdictEl = document.getElementById('gap-verdict');
  if (verdictEl && data.verdict) verdictEl.textContent = '🤖 ' + data.verdict;
}

analyseGapBtn.addEventListener('click', async () => {
  if (!state.profileId || !state.parsed) {
    showToast('Please upload your resume first.', 'error');
    return;
  }

  const role = roleSelect.value || 'Software Developer';
  analyseGapBtn.textContent = 'Analysing…';
  analyseGapBtn.disabled = true;
  roleSelect.disabled = true;

  try {
    await runSkillGap(role);
    showToast(`Skill gap analysed for ${role}.`, 'success');
  } catch (err) {
    console.error('Skill gap analysis error:', err);
    showToast('Skill gap analysis failed: ' + err.message, 'error');
  } finally {
    analyseGapBtn.textContent = 'Analyse Gap';
    analyseGapBtn.disabled = false;
    roleSelect.disabled = false;
  }
});

// ── Interview Questions ────────────────────────────────────────────────────
async function runInterviewQuestions() {
  const res = await fetch('/interview-questions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile_id: state.profileId, skills: state.parsed?.skills || [], role: roleSelect.value })
  });
  state.questions = await res.json();
  renderQuestions(state.activeLevel);
}

function renderQuestions(level) {
  state.activeLevel = level;
  const qs   = state.questions?.[level] || [];
  const list = document.getElementById('questions-list');
  list.innerHTML = qs.length
    ? qs.map((q, i) => `
        <div class="question-card" style="animation-delay:${i * 0.05}s">
          <div class="q-num">Q${String(i + 1).padStart(2, '0')}</div>
          <div class="q-text">${esc(q)}</div>
        </div>`).join('')
    : '<p class="empty-note">No questions available.</p>';
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    if (!state.profileId) { showToast('Please upload your resume first.', 'error'); return; }
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    if (!state.questions) {
      try { await runInterviewQuestions(); }
      catch (err) { showToast('Interview generation error: ' + err.message, 'error'); }
    } else {
      renderQuestions(btn.dataset.level);
    }
  });
});

// ── Roadmap ────────────────────────────────────────────────────────────────
async function runRoadmap(role) {
  role = role || roleSelect.value;

  if (!state.profileId) {
    throw new Error('Please upload a resume first.');
  }

  const res = await fetch('/roadmap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profile_id: state.profileId,
      role,
      missing_skills: state.skillGap?.missing || [],
      current_skills: state.parsed?.skills || []
    })
  });

  const data = await res.json();

  if (!res.ok || data.error) {
    throw new Error(data.error || 'Roadmap generation failed');
  }

  state.roadmap = data;
  renderRoadmap(state.roadmap);
}

function renderRoadmap(steps) {
  if (!Array.isArray(steps)) {
    document.getElementById('roadmap-timeline').innerHTML =
      '<p class="empty-note">No roadmap available yet.</p>';
    return;
  }

  document.getElementById('roadmap-timeline').innerHTML = steps.map((step, i) => `
    <div class="roadmap-step" style="animation-delay:${i * 0.07}s">
      <div class="roadmap-dot">${step.week === 0 ? '★' : `W${step.week}`}</div>
      <div class="roadmap-content">
        <div class="roadmap-week">${step.week === 0 ? 'Priority' : `Week ${step.week}`}</div>
        <div class="roadmap-title">${esc(step.title)}</div>
        <div class="roadmap-tasks">
          ${(step.tasks || []).map(t => `<div class="roadmap-task">${esc(t)}</div>`).join('')}
        </div>
      </div>
    </div>`).join('');
}

// ── Download Report ────────────────────────────────────────────────────────
downloadBtn.addEventListener('click', async () => {
  if (!state.parsed) { showToast('Upload a resume first.', 'error'); return; }
  try {
    const res = await fetch('/download-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile_id: state.profileId,
        role:       roleSelect.value,
        parsed:     state.parsed,
        ats:        state.ats,
        skill_gap:  state.skillGap  || {},
        questions:  state.questions || {},
        roadmap:    state.roadmap   || []
      })
    });
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = 'career_report.txt';
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast('Download error: ' + err.message, 'error');
  }
});

// ── Chat code rendering styles ───────────────────────────────────────────
(function injectChatCodeStyles() {
  if (document.getElementById('ai-copilot-code-styles')) return;

  const style = document.createElement('style');
  style.id = 'ai-copilot-code-styles';
  style.textContent = `
    .chat-text {
      white-space: pre-wrap;
      line-height: 1.55;
    }

    .code-card {
      margin: 12px 0;
      border: 1px solid rgba(255,255,255,.12);
      border-radius: 10px;
      overflow: hidden;
      background: rgba(0,0,0,.28);
    }

    .code-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(255,255,255,.1);
      font-size: 12px;
      font-weight: 600;
    }

    .code-language {
      opacity: .85;
      letter-spacing: .04em;
      text-transform: uppercase;
    }

    .copy-code-btn {
      border: 1px solid rgba(255,255,255,.18);
      background: rgba(255,255,255,.06);
      color: inherit;
      border-radius: 6px;
      padding: 4px 9px;
      cursor: pointer;
      font-size: 11px;
    }

    .copy-code-btn:hover {
      background: rgba(255,255,255,.12);
    }

    .typing-bubble {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      min-width: 88px;
    }

    .thinking-label {
      font-size: 12px;
      opacity: .72;
      font-weight: 500;
    }

    .thinking-dots {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .thinking-dots i {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: currentColor;
      opacity: .35;
      animation: aiCopilotThinking 1.15s infinite ease-in-out;
    }

    .thinking-dots i:nth-child(2) {
      animation-delay: .16s;
    }

    .thinking-dots i:nth-child(3) {
      animation-delay: .32s;
    }

    @keyframes aiCopilotThinking {
      0%, 60%, 100% {
        transform: translateY(0);
        opacity: .3;
      }
      30% {
        transform: translateY(-4px);
        opacity: 1;
      }
    }

    .code-block {
      margin: 0;
      padding: 14px;
      overflow-x: auto;
      white-space: pre;
      font-family: Consolas, Monaco, "Courier New", monospace;
      font-size: 12px;
      line-height: 1.55;
    }
  `;
  document.head.appendChild(style);
})();

// ── AI Chat ────────────────────────────────────────────────────────────────
async function sendChat(text) {
  text = text.trim();
  if (!text) return;

  appendMsg(text, 'user');
  chatInput.value = '';

  // Keep the copilot's thinking animation visible for at least 3.5 seconds.
  // If the API takes longer, the animation naturally remains until the
  // response arrives.
  const typingId = appendTyping();
  const minimumThinkingTime = 3500;
  const thinkingStartedAt = Date.now();

  const waitForMinimumThinkingTime = async () => {
    const elapsed = Date.now() - thinkingStartedAt;
    const remaining = Math.max(0, minimumThinkingTime - elapsed);
    if (remaining > 0) {
      await new Promise(resolve => setTimeout(resolve, remaining));
    }
  };

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile_id: state.profileId,
        message: text
      })
    });

    const data = await res.json();

    await waitForMinimumThinkingTime();

    removeTyping(typingId);

    if (!res.ok || data.error) {
      appendMsg(
        data.error || 'Sorry, something went wrong. Please try again.',
        'bot'
      );
      return;
    }

    appendMsg(data.response || 'I could not generate a response.', 'bot');
  } catch {
    await waitForMinimumThinkingTime();
    removeTyping(typingId);
    appendMsg('Sorry, something went wrong. Please try again.', 'bot');
  }
}

function renderBotMessage(text) {
  // Render Markdown-style fenced code blocks as separate, copyable code cards.
  // Everything else remains safely escaped plain text.
  const fenceRegex = /```([a-zA-Z0-9_+#.-]+)?\s*\n?([\s\S]*?)```/g;
  let html = '';
  let lastIndex = 0;
  let match;
  let codeIndex = 0;

  while ((match = fenceRegex.exec(text)) !== null) {
    const before = text.slice(lastIndex, match.index);
    if (before.trim()) {
      html += `<div class="chat-text">${esc(before.trim())}</div>`;
    }

    const language = (match[1] || 'code').toLowerCase();
    const code = match[2].replace(/^\n/, '').replace(/\n$/, '');
    const labelMap = {
      html: 'HTML',
      css: 'CSS',
      javascript: 'JavaScript',
      js: 'JavaScript',
      typescript: 'TypeScript',
      ts: 'TypeScript',
      python: 'Python',
      py: 'Python',
      react: 'React / JSX',
      jsx: 'React / JSX',
      sql: 'SQL',
      json: 'JSON',
      bash: 'Bash',
      sh: 'Shell',
      powershell: 'PowerShell',
      java: 'Java',
      cpp: 'C++',
      c: 'C',
      csharp: 'C#',
      php: 'PHP',
      code: 'Code'
    };
    const label = labelMap[language] || language.toUpperCase();

    html += `
      <div class="code-card">
        <div class="code-card-header">
          <span class="code-language">${esc(label)}</span>
          <button type="button" class="copy-code-btn" data-code-index="${codeIndex}">
            Copy
          </button>
        </div>
        <pre class="code-block"><code>${esc(code)}</code></pre>
      </div>
    `;

    codeIndex += 1;
    lastIndex = fenceRegex.lastIndex;
  }

  const after = text.slice(lastIndex);
  if (after.trim()) {
    html += `<div class="chat-text">${esc(after.trim())}</div>`;
  }

  return html || `<div class="chat-text">${esc(text)}</div>`;
}

function appendMsg(text, role) {
  const div = document.createElement('div');
  div.className = `chat-msg ${role}`;

  const content = role === 'bot'
    ? renderBotMessage(text)
    : `<div class="chat-text">${esc(text)}</div>`;

  div.innerHTML = `
    <div class="chat-avatar">${role === 'bot' ? '◈' : 'ME'}</div>
    <div class="chat-bubble">${content}</div>`;

  chatMessages.appendChild(div);

  // Attach copy handlers only to the newly-created message.
  div.querySelectorAll('.copy-code-btn').forEach(button => {
    button.addEventListener('click', async () => {
      const codeCard = button.closest('.code-card');
      const code = codeCard?.querySelector('code')?.textContent || '';

      try {
        await navigator.clipboard.writeText(code);
        const oldText = button.textContent;
        button.textContent = 'Copied!';
        setTimeout(() => { button.textContent = oldText; }, 1200);
      } catch {
        button.textContent = 'Copy failed';
        setTimeout(() => { button.textContent = 'Copy'; }, 1200);
      }
    });
  });

  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendTyping() {
  const id = 'typing-' + Date.now();
  const div = document.createElement('div');

  div.id = id;
  div.className = 'chat-msg bot';
  div.innerHTML = `
    <div class="chat-avatar">◈</div>
    <div class="chat-bubble typing-bubble">
      <span class="thinking-label">Thinking</span>
      <span class="thinking-dots">
        <i></i><i></i><i></i>
      </span>
    </div>`;

  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  return id;
}

function removeTyping(id) {
  document.getElementById(id)?.remove();
}

chatSend.addEventListener('click', () => sendChat(chatInput.value));
chatInput.addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(chatInput.value); });
document.querySelectorAll('.quick-prompt').forEach(btn => {
  btn.addEventListener('click', () => sendChat(btn.dataset.prompt));
});

// ── Toast Notifications ────────────────────────────────────────────────────
function showToast(message, type = 'info') {
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = message;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('toast-show'), 10);
  setTimeout(() => { t.classList.remove('toast-show'); setTimeout(() => t.remove(), 400); }, 3500);
}

// ── Helpers ────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}