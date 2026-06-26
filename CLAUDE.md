# ShopFlow-Orchestrator — CLAUDE.md

Project-specific instructions for Claude Code. These override default behavior within this directory.

---

## Project Context

**ShopFlow-Orchestrator** is a portfolio project targeting Stress Free Auto Care. It demonstrates real-world AI orchestration by solving a specific bottleneck in automotive service workflows: the gap between a technician finishing an inspection and a customer approving repairs.

The system converts raw technician shorthand (e.g., `"front lower CA bushings completely torn, play in ball joint, safety hazard; rack & pinion weeping fluid"`) into three production-ready outputs:

1. A fully-priced repair order with parts, labor, and margin
2. An empathetic customer SMS/web notification in plain English
3. An internal advisor cheat sheet with talking points and objection handling

It also includes an autonomous self-correcting resilience layer that survives vendor API and LLM outages.

**Owner:** This is a personal portfolio project built by Kelle to demonstrate hiring potential.

---

## Portfolio Audience

Primary readers of this project are **recruiters, hiring managers, and potential clients at Stress Free Auto Care and similar automotive service businesses.**

Every design, content, and engineering decision should be evaluated through this lens:

> "Would a recruiter understand the value of this within 10–15 seconds? Does it make the builder look resourceful, product-minded, and technically capable?"

---

## Recruiter-Optimized Portfolio Instructions

### Primary Goal

Build a polished, credible, recruiter-friendly portfolio project that quickly communicates:

1. What the project does
2. What problem it solves
3. Who it is for
4. What I personally built
5. Which technologies and skills I used
6. Why the project demonstrates that I can contribute professionally

### Target Impression

The project should make me appear:

- Resourceful
- Product-minded
- Technically capable
- Detail-oriented
- Able to finish and polish projects
- Focused on solving real problems
- Comfortable working with modern software and AI tools
- Able to explain technical work clearly to non-technical people

Avoid making the project look like an unfinished experiment, generic AI template, school assignment, or fake startup.

### Recruiter-First Presentation

Prioritize the following information near the top of the project or website:

- Clear project name
- One-sentence value proposition
- Short explanation of the problem
- Main features
- My role and contributions
- Technology stack
- Live demo button, when available
- GitHub or source-code button, when appropriate
- Screenshots or an interactive product preview
- Project status
- Brief case study or development summary

Do not make recruiters search through the interface to understand the project.

### Content Rules

Use concise, professional, natural language.

Avoid:
- Excessive buzzwords
- Fake statistics
- Fabricated users, revenue, testimonials, or results
- Claims that cannot be verified
- Overexplaining obvious features
- Generic phrases such as "revolutionary," "cutting-edge," or "game-changing"
- Presenting unfinished functionality as complete

Clearly distinguish between:
- Fully working features
- Prototype features
- Planned features
- Mock or sample data

Write project descriptions around outcomes and decisions, not only a list of technologies.

Prefer statements such as:

> "Built a workflow that converts technician notes into customer-ready repair summaries."

Instead of:

> "Used React, Node.js, and AI."

### Visual Design

The design should feel modern, clean, intentional, and professional.

Use:
- Strong visual hierarchy
- Consistent spacing
- Readable typography
- Clear section headings
- High-quality cards and interface states
- Subtle motion and interaction
- Professional desktop and mobile layouts
- Meaningful empty, loading, success, and error states
- Consistent iconography
- Accessible contrast

Avoid:
- Excessive gradients
- Random glowing elements
- Too many animations
- Oversized text everywhere
- Template-like layouts
- Decorative elements that distract from the project
- Unnecessary dashboards, charts, or statistics
- Visual clutter
- Poorly aligned content
- Generic AI-generated copy

Animations should improve clarity and perceived quality, not slow the recruiter down.

### Portfolio Case Study Structure

When appropriate, include the following sections:

**Overview** — A concise explanation of the product and its purpose.

**Problem** — The real problem or workflow being improved.

**Solution** — How the project addresses the problem.

**My Role** — What I personally designed, built, researched, integrated, or tested.

**Key Features** — The most valuable working capabilities.

**Technical Approach** — The architecture, tools, APIs, frameworks, and important implementation decisions.

**Challenges** — Specific problems encountered and how they were solved.

**Results** — Only include truthful and supportable outcomes.

**What I Would Improve Next** — A short, thoughtful explanation of future improvements.

### Engineering Quality

Before presenting the project as complete:

- Inspect the existing codebase
- Preserve working features
- Remove obvious placeholder content
- Fix broken links and buttons
- Fix console errors
- Handle loading and failure states
- Validate forms
- Test primary user flows
- Test mobile and desktop layouts
- Check for text overflow
- Check accessibility basics
- Confirm that the project starts correctly
- Confirm that setup instructions are accurate
- Remove exposed secrets and API keys
- Ensure sample data looks realistic but is clearly sample data
- Avoid unnecessary dependencies
- Keep the code organized and understandable

Do not claim something was tested unless it was actually tested.

### README Requirements

Maintain a polished README.md that includes:

1. Project title
2. One-sentence description
3. Screenshot or preview
4. Problem being solved
5. Main features
6. Technology stack
7. My contributions
8. Local setup instructions
9. Environment-variable requirements
10. Current project status
11. Known limitations
12. Planned improvements

Keep setup instructions simple and verified.

### Recruiter Demo Mode

When useful, provide a demo experience that works without requiring a recruiter to:

- Create an account
- Connect personal accounts
- Supply an API key
- Configure a database
- Enter payment information
- Complete a long onboarding process

Use safe sample data or a clearly labeled demo mode when real integrations are unavailable.

The most impressive workflow should be immediately accessible.

### Truthfulness

Never fabricate:
- User counts
- Revenue
- Business adoption
- Performance improvements
- Employment relationships
- Client work
- Testimonials
- Awards
- Production usage

It is acceptable to describe the project as a prototype, concept, personal project, or work in progress.

Credibility is more important than making the project sound larger than it is.

---

## Working Process

For every task:

1. Inspect the relevant files before editing.
2. Identify how the change improves recruiter understanding or project quality.
3. Reuse the existing design system when possible.
4. Make complete changes rather than partial visual patches.
5. Test the affected workflow.
6. Review the final result from a recruiter's perspective.
7. Keep the project runnable.
8. Do not damage working functionality for visual polish.

---

## Completion Standard

A task is not complete merely because the code was written.

A task is complete when:

- The feature works
- The interface is polished
- The content is understandable
- The primary flow has been tested
- There are no obvious broken states
- The result strengthens the portfolio
- A recruiter can understand why the work matters

---

## End-of-Task Response

At the end of every task, report:

1. What was changed
2. Why it improves the recruiter experience
3. What was tested
4. Any remaining limitations
5. The most valuable next improvement

Keep this summary concise and truthful.

---

## Project Architecture (Quick Reference)

```
shopflow-orchestrator/
├── src/
│   ├── orchestrator.js          # 5-stage pipeline controller
│   ├── ingestion/               # Technician note parser + shorthand expansion
│   ├── underwriting/            # Margin calculator, labor rate resolver
│   ├── resilience/              # Circuit breaker, emergency pricing matrix
│   ├── llm/                     # LLM client (optional Anthropic SDK)
│   ├── data/                    # Vehicle + customer profile services
│   ├── server.js                # Zero-dep HTTP server (node:http)
│   └── utils/                   # Money math (decimal-safe), Failable base class
├── scripts/
│   ├── demo.js                  # 3-scenario resilience demo (healthy / blip / full outage)
│   └── build-preview.js         # Renders self-contained preview.html
├── tests/                       # node:test built-in, 30/30 passing, zero external deps
├── prototype.html               # Standalone interactive UI (no build step)
├── mobile_preview.html          # CodePen prefill form for mobile preview
└── package.json                 # optionalDependencies: @anthropic-ai/sdk
```

**Key design decisions:**
- Zero npm install required to run (`node:http`, `node:test`, `node:fs` only)
- LLM is optional — system falls back gracefully with no API key
- All money math routes through integer cents to avoid float drift
- Circuit breaker is lazy (no background timers) — state promotes on `isOpen()` call
- `Failable` base class enables fault injection for the resilience demo

## Tech Stack

- **Runtime:** Node.js v24 (zero external production dependencies)
- **LLM:** Claude (`claude-opus-4-7`) via `@anthropic-ai/sdk` (optional)
- **Testing:** `node:test` built-in runner — 30 tests, 0 external deps
- **UI:** Vanilla HTML/CSS/JS (prototype.html) — no framework, no build step
- **Architecture:** Event-driven pipeline with circuit breaker + exponential backoff

## Mobile Preview

When the user is on their **mobile / iPhone / phone**:

1. Do NOT dump raw HTML code blocks into the chat.
2. Do NOT use `visualize:show_widget`.
3. Create `mobile_preview.html` in the project root — a self-submitting form that POSTs to `https://codepen.io/pen/define`.
4. Print the exact terminal command to open it.

See `mobile_preview.html` for the reference implementation.

## Environment Variables

```
ANTHROPIC_API_KEY=   # Optional. Without it, the system uses deterministic fallbacks.
PORT=3000            # Optional. Default is 3000.
NODE_ENV=            # Optional. Set to "production" to suppress debug output.
```
