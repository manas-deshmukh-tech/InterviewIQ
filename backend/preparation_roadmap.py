"""
InterviewIQ Personalized Interview Preparation Roadmap Engine

Builds track- and experience-level-calibrated roadmaps aligned to InterviewIQ's
canonical roles, experience levels, and Practice & Learn modules.
Never fabricates completed progress and preserves user history across track or
level transitions.
"""

import hashlib
import re
from typing import Any, Dict, List, Optional, Tuple


VALID_PREPARATION_STATUSES = ("not_started", "in_progress", "completed")
PRIORITY_RANK = {"High": 0, "Medium": 1, "Low": 2}
CATEGORY_ORDER = [
    "Fundamentals",
    "Programming",
    "Data Structures and Algorithms",
    "Core Engineering Concepts",
    "Databases",
    "Projects and Practical Skills",
    "Technical Interview Preparation",
    "HR and Behavioral Preparation",
]

# Practice & Learn module indices matching src/modules/appLayout.js
PRACTICE_MODULES = {
    0: "STAR Behavioral Framework",
    1: "Technical Problem Articulation",
    2: "System Design & Scalability",
    3: "Verbal Delivery & Cadence",
    4: "Webcam Proctor & Body Language",
    5: "Executive & Cultural Fit (HR)",
}

TRACK_ALIASES: Dict[str, str] = {
    "software_developer": "Software Developer",
    "software developer": "Software Developer",
    "software engineer": "Software Developer",
    "full_stack_developer": "Full Stack Developer",
    "full stack developer": "Full Stack Developer",
    "full stack engineer": "Full Stack Developer",
    "fullstack developer": "Full Stack Developer",
    "python_developer": "Python Developer",
    "python developer": "Python Developer",
    "python": "Python Developer",
    "java_developer": "Java Developer",
    "java developer": "Java Developer",
    "java": "Java Developer",
    "data_analyst": "Data Analyst",
    "data analyst": "Data Analyst",
    "data_scientist": "Data Scientist",
    "data scientist": "Data Scientist",
    "aiml_engineer": "AI/ML Engineer",
    "ai/ml engineer": "AI/ML Engineer",
    "ai / ml engineer": "AI/ML Engineer",
    "ai engineer": "AI/ML Engineer",
    "ml engineer": "AI/ML Engineer",
    "cybersecurity_analyst": "Cybersecurity Analyst",
    "cybersecurity analyst": "Cybersecurity Analyst",
    "cybersecurity": "Cybersecurity Analyst",
    "security analyst": "Cybersecurity Analyst",
    "uiux_designer": "UI/UX Designer",
    "ui/ux designer": "UI/UX Designer",
    "ui / ux designer": "UI/UX Designer",
    "ux designer": "UI/UX Designer",
    "product designer": "UI/UX Designer",
    "business_analyst": "Business Analyst",
    "business analyst": "Business Analyst",
    "hr_interview": "HR Interview",
    "hr interview": "HR Interview",
    "hr": "HR Interview",
    "fresher_interview": "General Fresher Interview",
    "general_fresher": "General Fresher Interview",
    "general fresher interview": "General Fresher Interview",
    "general fresher": "General Fresher Interview",
    "fresher": "General Fresher Interview",
}


def normalize_target_track(raw_track: Optional[str]) -> Dict[str, Any]:
    """Resolves stored user.target_role without silently overwriting custom targets."""
    cleaned = str(raw_track or "").strip()
    if not cleaned:
        return {
            "isSet": False,
            "rawTarget": None,
            "matchedCanonical": None,
            "isCustom": False,
            "displayTrack": None,
        }
    canonical = TRACK_ALIASES.get(cleaned.lower())
    if canonical:
        return {
            "isSet": True,
            "rawTarget": cleaned,
            "matchedCanonical": canonical,
            "isCustom": False,
            "displayTrack": cleaned,
        }
    return {
        "isSet": True,
        "rawTarget": cleaned,
        "matchedCanonical": None,
        "isCustom": True,
        "displayTrack": cleaned,
    }


def normalize_experience_level(raw_level: Optional[str]) -> Dict[str, Any]:
    """Maps profile level strings into 'entry', 'mid', 'senior', or None."""
    cleaned = str(raw_level or "").strip()
    if not cleaned:
        return {"isSet": False, "displayLevel": None, "tier": None}

    lower = cleaned.lower()
    if any(tok in lower for tok in ("entry", "fresher", "junior", "intern", "0-2")):
        tier = "entry"
    elif any(tok in lower for tok in ("senior", "lead", "staff", "principal", "architect", "5+")):
        tier = "senior"
    elif any(tok in lower for tok in ("mid", "intermediate", "3-5")):
        tier = "mid"
    else:
        tier = "mid"

    return {"isSet": True, "displayLevel": cleaned, "tier": tier}


def _topic(
    topic_id: str,
    category: str,
    title: str,
    description: str,
    priority: str = "Medium",
    action_guidance: str = "",
    practice_idx: Optional[int] = None,
    interview_role: Optional[str] = None,
    entry_priority: Optional[str] = None,
    mid_priority: Optional[str] = None,
    senior_priority: Optional[str] = None,
    entry_note: Optional[str] = None,
    senior_note: Optional[str] = None,
    foundation_weight: int = 50,
    senior_weight: int = 50,
) -> Dict[str, Any]:
    return {
        "id": topic_id,
        "category": category,
        "title": title,
        "description": description,
        "priority": priority,
        "actionGuidance": action_guidance,
        "practiceModuleIdx": practice_idx,
        "practiceModuleLabel": PRACTICE_MODULES.get(practice_idx) if practice_idx is not None else None,
        "interviewRole": interview_role,
        "_tierPriority": {
            "entry": entry_priority or priority,
            "mid": mid_priority or priority,
            "senior": senior_priority or priority,
        },
        "_tierNote": {
            "entry": entry_note,
            "senior": senior_note,
        },
        "_foundationWeight": foundation_weight,
        "_seniorWeight": senior_weight,
    }


# Reusable canonical topic catalog so progress on shared skills persists across track transitions
SHARED_TOPICS: Dict[str, Dict[str, Any]] = {
    "fund-cs-basics": _topic(
        "fund-cs-basics",
        "Fundamentals",
        "Computer Science & OS Basics",
        "Understand processes vs threads, memory allocation, networking fundamentals, and HTTP request lifecycles.",
        priority="Medium",
        entry_priority="High",
        mid_priority="Medium",
        senior_priority="Low",
        entry_note="Start here before frameworks so technical fundamentals feel intuitive.",
        action_guidance="Review process/thread scheduling and trace a full HTTP/DNS request.",
        practice_idx=1,
        foundation_weight=10,
        senior_weight=85,
    ),
    "prog-git-testing": _topic(
        "prog-git-testing",
        "Programming",
        "Git Workflows, Debugging & Unit Testing",
        "Write isolated unit tests, read stack traces methodically, and resolve branch conflicts cleanly.",
        priority="Medium",
        entry_priority="High",
        mid_priority="Medium",
        senior_priority="Low",
        action_guidance="Practice writing boundary unit tests and debugging failing edge cases aloud.",
        practice_idx=1,
        foundation_weight=18,
        senior_weight=75,
    ),
    "prog-python-core": _topic(
        "prog-python-core",
        "Programming",
        "Python Data Model, Decorators & Iterators",
        "Master list/dict internals, generators, context managers, comprehensions, and exception design.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="Medium",
        action_guidance="Explain mutable default arguments, GIL behavior, and generator memory efficiency.",
        practice_idx=1,
        foundation_weight=12,
        senior_weight=55,
    ),
    "prog-python-async-oop": _topic(
        "prog-python-async-oop",
        "Programming",
        "Python Concurrency, AsyncIO & Clean OOP",
        "Compare asyncio event loops, multiprocessing vs threading, typing protocols, and dependency injection.",
        priority="Medium",
        entry_priority="Low",
        mid_priority="High",
        senior_priority="High",
        senior_note="Focus on diagnosing event-loop blocking and CPU-bound worker isolation.",
        action_guidance="Walk through when to use async I/O vs process pools in web backends.",
        practice_idx=1,
        foundation_weight=55,
        senior_weight=25,
    ),
    "prog-java-core": _topic(
        "prog-java-core",
        "Programming",
        "Java OOP, Collections & Streams",
        "Master interfaces vs abstract classes, HashMap/ConcurrentHashMap internals, generics, and Stream pipelines.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="Medium",
        action_guidance="Explain equals/hashCode contracts and internal HashMap bucket resizing.",
        practice_idx=1,
        foundation_weight=12,
        senior_weight=55,
    ),
    "prog-java-jvm-concurrency": _topic(
        "prog-java-jvm-concurrency",
        "Programming",
        "JVM Memory Model & Java Concurrency",
        "Understand heap vs metaspace, GC tuning basics, thread pools, CompletableFuture, and lock contention.",
        priority="Medium",
        entry_priority="Low",
        mid_priority="High",
        senior_priority="High",
        senior_note="Be ready to explain GC pause trade-offs and deadlock prevention strategies.",
        action_guidance="Compare synchronized blocks, ReentrantLock, and ExecutorService thread pools.",
        practice_idx=1,
        foundation_weight=65,
        senior_weight=20,
    ),
    "prog-js-ts-fundamentals": _topic(
        "prog-js-ts-fundamentals",
        "Programming",
        "JavaScript Event Loop, Async/Await & Closures",
        "Understand microtasks vs macrotasks, lexical closures, prototypes, promises, and error propagation.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="Medium",
        action_guidance="Trace promise microtask execution order and fix common async race bugs.",
        practice_idx=1,
        foundation_weight=14,
        senior_weight=60,
    ),
    "dsa-arrays-hashing": _topic(
        "dsa-arrays-hashing",
        "Data Structures and Algorithms",
        "Arrays, Strings, Hash Maps & Two Pointers",
        "Solve lookup, frequency counting, sliding window, and in-place array problems with clear O(N) reasoning.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="Medium",
        entry_note="Build fluency on brute-force first, then optimize cleanly using hash maps.",
        action_guidance="State time and space complexity upfront on 5 sliding-window problems.",
        practice_idx=1,
        foundation_weight=20,
        senior_weight=60,
    ),
    "dsa-trees-graphs": _topic(
        "dsa-trees-graphs",
        "Data Structures and Algorithms",
        "Trees, Graphs, BFS/DFS & Recursion",
        "Traverse hierarchical and graph structures, detect cycles, and reason cleanly about recursion call stacks.",
        priority="Medium",
        entry_priority="Medium",
        mid_priority="High",
        senior_priority="Medium",
        action_guidance="Contrast BFS shortest-path guarantees against DFS traversal memory usage.",
        practice_idx=1,
        foundation_weight=42,
        senior_weight=45,
    ),
    "dsa-complexity-patterns": _topic(
        "dsa-complexity-patterns",
        "Data Structures and Algorithms",
        "Heaps, Stacks, Binary Search & Complexity Trade-offs",
        "Recognize priority-queue, monotonic-stack, and binary-search-on-answer patterns during live coding.",
        priority="Medium",
        entry_priority="Low",
        mid_priority="Medium",
        senior_priority="Medium",
        action_guidance="Practice identifying invariant conditions before coding binary search.",
        practice_idx=1,
        foundation_weight=58,
        senior_weight=48,
    ),
    "core-http-rest": _topic(
        "core-http-rest",
        "Core Engineering Concepts",
        "REST API Design, Auth & Error Contracts",
        "Design idempotent endpoints, proper HTTP status semantics, pagination, JWT auth, and input validation.",
        priority="High",
        entry_priority="Medium",
        mid_priority="High",
        senior_priority="High",
        action_guidance="Audit an API route for authentication, idempotency, and structured validation.",
        practice_idx=2,
        foundation_weight=35,
        senior_weight=30,
    ),
    "core-system-design": _topic(
        "core-system-design",
        "Core Engineering Concepts",
        "System Design, Caching & Horizontal Scaling",
        "Evaluate bottlenecks, Redis/CDN caching, load balancing, async queues, and graceful failure handling.",
        priority="Medium",
        entry_priority="Low",
        mid_priority="High",
        senior_priority="High",
        entry_note="Focus on high-level client-server-database flow rather than premature sharding.",
        senior_note="Expect deep follow-ups on backpressure, consistency models, and failure blast radius.",
        action_guidance="Practice explaining a 50x read-scaling architecture in Practice & Learn.",
        practice_idx=2,
        foundation_weight=78,
        senior_weight=8,
    ),
    "db-sql-modeling": _topic(
        "db-sql-modeling",
        "Databases",
        "Relational Schema Modeling & SQL Queries",
        "Write multi-table joins, GROUP BY aggregations, window functions, and normalize entities cleanly.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="Medium",
        action_guidance="Practice INNER vs LEFT JOIN edge cases and ROW_NUMBER/RANK window queries.",
        practice_idx=1,
        foundation_weight=25,
        senior_weight=55,
    ),
    "db-indexing-transactions": _topic(
        "db-indexing-transactions",
        "Databases",
        "B-Tree Indexing, ACID Transactions & Locking",
        "Diagnose slow queries with EXPLAIN, pick composite index column order, and handle isolation levels.",
        priority="Medium",
        entry_priority="Low",
        mid_priority="High",
        senior_priority="High",
        senior_note="Connect isolation anomalies directly to optimistic vs pessimistic locking.",
        action_guidance="Analyze a slow query plan and explain why index selectivity matters.",
        practice_idx=2,
        foundation_weight=70,
        senior_weight=18,
    ),
    "proj-defense-portfolio": _topic(
        "proj-defense-portfolio",
        "Projects and Practical Skills",
        "End-to-End Project Architecture & Defense",
        "Prepare a crisp 2-minute walkthrough covering problem statement, your exact ownership, trade-offs, and metrics.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="High",
        action_guidance="Upload your resume in Start Interview and rehearse project defense questions.",
        practice_idx=0,
        foundation_weight=48,
        senior_weight=22,
    ),
    "prep-tech-tradeoffs": _topic(
        "prep-tech-tradeoffs",
        "Technical Interview Preparation",
        "Live Problem Articulation & Trade-Off Framing",
        "Think aloud cleanly: restate constraints, compare approaches, handle edge cases, and keep a steady cadence.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="High",
        action_guidance="Run a targeted mock interview and review Verbal Delivery feedback.",
        practice_idx=1,
        foundation_weight=52,
        senior_weight=16,
    ),
    "prep-delivery-cadence": _topic(
        "prep-delivery-cadence",
        "Technical Interview Preparation",
        "Spoken Clarity, Pacing & Camera Presence",
        "Target 125–150 WPM, reduce filler words, use clear signposting, and maintain composed eye contact.",
        priority="Medium",
        entry_priority="Medium",
        mid_priority="Medium",
        senior_priority="Medium",
        action_guidance="Complete a Verbal Delivery or Webcam Proctor drill before timed rounds.",
        practice_idx=3,
        foundation_weight=62,
        senior_weight=62,
    ),
    "hr-self-intro": _topic(
        "hr-self-intro",
        "HR and Behavioral Preparation",
        "90-Second Career Story & Role Motivation",
        "Structure your background, strongest projects, and authentic alignment with the role clearly.",
        priority="Medium",
        entry_priority="High",
        mid_priority="Medium",
        senior_priority="Medium",
        action_guidance="Rehearse your 90-second intro and test it with an HR Interview mock round.",
        practice_idx=5,
        foundation_weight=30,
        senior_weight=50,
    ),
    "hr-star-behavioral": _topic(
        "hr-star-behavioral",
        "HR and Behavioral Preparation",
        "STAR Behavioral Storytelling & Conflict Resolution",
        "Prepare 4 quantified STAR stories covering ownership, ambiguity, constructive conflict, and missed deadlines.",
        priority="High",
        entry_priority="High",
        mid_priority="High",
        senior_priority="High",
        senior_note="Emphasize cross-team influence, mentoring decisions, and measurable business outcomes.",
        action_guidance="Draft Situation, Task, Action, and quantified Result before launching HR mock.",
        practice_idx=0,
        foundation_weight=54,
        senior_weight=24,
    ),
}


TRACK_SPECIFIC_TOPICS: Dict[str, List[Dict[str, Any]]] = {
    "Software Developer": [
        SHARED_TOPICS["fund-cs-basics"],
        SHARED_TOPICS["prog-git-testing"],
        SHARED_TOPICS["dsa-arrays-hashing"],
        SHARED_TOPICS["dsa-trees-graphs"],
        SHARED_TOPICS["dsa-complexity-patterns"],
        SHARED_TOPICS["core-http-rest"],
        SHARED_TOPICS["core-system-design"],
        SHARED_TOPICS["db-sql-modeling"],
        SHARED_TOPICS["db-indexing-transactions"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "Full Stack Developer": [
        SHARED_TOPICS["fund-cs-basics"],
        SHARED_TOPICS["prog-js-ts-fundamentals"],
        SHARED_TOPICS["prog-git-testing"],
        SHARED_TOPICS["dsa-arrays-hashing"],
        SHARED_TOPICS["dsa-trees-graphs"],
        _topic(
            "core-fe-state-rendering",
            "Core Engineering Concepts",
            "Frontend State Management, DOM & Accessibility",
            "Master component state lifecycles, async data caching, XSS escaping, and responsive UI ergonomics.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Trace state updates across auth/API errors and verify Light/Dark keyboard accessibility.",
            practice_idx=1,
            foundation_weight=22,
            senior_weight=40,
        ),
        SHARED_TOPICS["core-http-rest"],
        SHARED_TOPICS["core-system-design"],
        SHARED_TOPICS["db-sql-modeling"],
        SHARED_TOPICS["db-indexing-transactions"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
    ],
    "Python Developer": [
        SHARED_TOPICS["fund-cs-basics"],
        SHARED_TOPICS["prog-python-core"],
        SHARED_TOPICS["prog-python-async-oop"],
        SHARED_TOPICS["prog-git-testing"],
        SHARED_TOPICS["dsa-arrays-hashing"],
        SHARED_TOPICS["dsa-trees-graphs"],
        _topic(
            "core-python-frameworks",
            "Core Engineering Concepts",
            "FastAPI / Django Request Lifecycle & Validation",
            "Build clean schema validation, dependency injection, background tasks, and structured error handling.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Trace a FastAPI request from Pydantic validation through database transaction commit.",
            practice_idx=2,
            foundation_weight=38,
            senior_weight=22,
        ),
        SHARED_TOPICS["core-system-design"],
        SHARED_TOPICS["db-sql-modeling"],
        SHARED_TOPICS["db-indexing-transactions"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
    ],
    "Java Developer": [
        SHARED_TOPICS["fund-cs-basics"],
        SHARED_TOPICS["prog-java-core"],
        SHARED_TOPICS["prog-java-jvm-concurrency"],
        SHARED_TOPICS["prog-git-testing"],
        SHARED_TOPICS["dsa-arrays-hashing"],
        SHARED_TOPICS["dsa-trees-graphs"],
        _topic(
            "core-spring-boot",
            "Core Engineering Concepts",
            "Spring Boot IoC, Transaction Boundaries & Microservices",
            "Explain dependency injection scopes, @Transactional rollback behavior, and resilient service calls.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Review checked vs unchecked exception rollback behavior in Spring transactions.",
            practice_idx=2,
            foundation_weight=42,
            senior_weight=20,
        ),
        SHARED_TOPICS["core-system-design"],
        SHARED_TOPICS["db-sql-modeling"],
        SHARED_TOPICS["db-indexing-transactions"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
    ],
    "Data Analyst": [
        _topic(
            "fund-stats-kpi",
            "Fundamentals",
            "Descriptive Statistics, KPIs & Experimental Thinking",
            "Distinguish mean vs median skew, conversion funnels, cohort retention, and A/B hypothesis basics.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Practice defining north-star KPIs and guardrail metrics for a product funnel.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=45,
        ),
        _topic(
            "prog-analyst-python-excel",
            "Programming",
            "Data Cleaning with Pandas, Excel & Spreadsheets",
            "Handle missing values, duplicate keys, pivot aggregations, and reproducible data transformations.",
            priority="High",
            entry_priority="High",
            mid_priority="Medium",
            senior_priority="Low",
            action_guidance="Prepare examples of messy dataset anomalies you diagnosed and corrected.",
            practice_idx=1,
            foundation_weight=18,
            senior_weight=75,
        ),
        SHARED_TOPICS["db-sql-modeling"],
        _topic(
            "db-sql-analytics",
            "Databases",
            "CTEs, Window Functions & Cohort Queries",
            "Solve retention, running total, and sessionization queries using CTEs and analytic SQL cleanly.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Write 5 multi-CTE queries calculating month-over-month cohort retention.",
            practice_idx=1,
            foundation_weight=38,
            senior_weight=20,
        ),
        _topic(
            "proj-bi-dashboards",
            "Projects and Practical Skills",
            "BI Storytelling, Visualization & Executive Insights",
            "Translate noisy charts into clear business decisions with caveats and stakeholder recommendations.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Summarize one dashboard project: metric choice, insight found, and action taken.",
            practice_idx=0,
            foundation_weight=50,
            senior_weight=22,
        ),
        _topic(
            "prep-case-root-cause",
            "Technical Interview Preparation",
            "Metric Drop Diagnosis & Product Case Prompts",
            "Walk systematically through seasonality, logging regressions, segment shifts, and funnel breakdowns.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Run a Data Analyst mock interview focusing on root-cause metric investigations.",
            practice_idx=1,
            foundation_weight=58,
            senior_weight=15,
        ),
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "Data Scientist": [
        _topic(
            "fund-prob-stats-ab",
            "Fundamentals",
            "Probability, Hypothesis Testing & Bayesian Reasoning",
            "Master p-values, confidence intervals, statistical power, multiple testing, and experiment pitfall checks.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Explain sample size calculation, Type I/II errors, and peeking traps clearly.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=25,
        ),
        SHARED_TOPICS["prog-python-core"],
        _topic(
            "core-ml-classical",
            "Core Engineering Concepts",
            "Supervised & Unsupervised Modeling, Bias-Variance Trade-Off",
            "Compare linear models, tree ensembles, regularization, feature leakage prevention, and calibration.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Trace how L1/L2 penalties, cross-validation, and class imbalance metrics work.",
            practice_idx=1,
            foundation_weight=22,
            senior_weight=42,
        ),
        SHARED_TOPICS["db-sql-modeling"],
        _topic(
            "proj-ds-evaluation",
            "Projects and Practical Skills",
            "Feature Engineering, Offline Evaluation & Business Impact",
            "Connect ROC-AUC / PR-AUC / RMSE directly to real deployment constraints and baseline comparisons.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Prepare a concrete walkthrough of how your model improved a measurable baseline.",
            practice_idx=0,
            foundation_weight=48,
            senior_weight=18,
        ),
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "AI/ML Engineer": [
        _topic(
            "fund-ml-math-optimization",
            "Fundamentals",
            "Linear Algebra, Gradient Optimization & Loss Functions",
            "Understand matrix dimensions, backpropagation intuition, cross-entropy vs MSE, and learning-rate schedules.",
            priority="Medium",
            entry_priority="High",
            mid_priority="Medium",
            senior_priority="Low",
            action_guidance="Explain vanishing gradients, normalization layers, and optimizer choices simply.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=75,
        ),
        SHARED_TOPICS["prog-python-core"],
        SHARED_TOPICS["prog-python-async-oop"],
        _topic(
            "core-deep-learning-llm",
            "Core Engineering Concepts",
            "Transformers, Embeddings, RAG & Fine-Tuning Trade-Offs",
            "Reason about attention cost, chunking/retrieval quality, hallucination guardrails, and prompt evaluation.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Compare RAG vs fine-tuning across latency, cost, and data freshness constraints.",
            practice_idx=2,
            foundation_weight=34,
            senior_weight=16,
        ),
        _topic(
            "core-mlops-serving",
            "Core Engineering Concepts",
            "Model Serving Latency, Batching & Drift Monitoring",
            "Design low-latency inference pipelines, quantization/batching trade-offs, and regression eval harnesses.",
            priority="Medium",
            entry_priority="Low",
            mid_priority="High",
            senior_priority="High",
            senior_note="Focus on p99 GPU/CPU utilization, model rollbacks, and evaluation datasets.",
            action_guidance="Design an end-to-end inference + evaluation pipeline for high concurrency.",
            practice_idx=2,
            foundation_weight=65,
            senior_weight=12,
        ),
        SHARED_TOPICS["db-sql-modeling"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
    ],
    "Cybersecurity Analyst": [
        _topic(
            "fund-sec-networking",
            "Fundamentals",
            "Networking Protocols, CIA Triad & Cryptography Basics",
            "Understand TCP/IP, TLS handshakes, PKI, hashing vs encryption, and identity/access models.",
            priority="High",
            entry_priority="High",
            mid_priority="Medium",
            senior_priority="Low",
            action_guidance="Walk step-by-step through a TLS handshake and password-hashing best practices.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=70,
        ),
        _topic(
            "core-owasp-appsec",
            "Core Engineering Concepts",
            "OWASP Top 10, Injection Defense & Auth Hardening",
            "Identify SQLi, XSS, CSRF, SSRF, broken access control (IDOR), and concrete parameter/escaping defenses.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Explain exploit mechanics and secure code fixes for 5 OWASP Top 10 risks.",
            practice_idx=1,
            foundation_weight=20,
            senior_weight=30,
        ),
        _topic(
            "core-soc-incident-response",
            "Core Engineering Concepts",
            "SIEM Triage, Threat Modeling & Incident Response",
            "Prioritize alerts, trace lateral movement indicators, isolate hosts, and run blameless postmortems.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Walk through containment, eradication, and recovery for a suspected credential leak.",
            practice_idx=2,
            foundation_weight=42,
            senior_weight=15,
        ),
        _topic(
            "prog-sec-scripting",
            "Programming",
            "Log Parsing & Security Automation Scripting",
            "Use Python or shell scripts cleanly to inspect auth logs, parse JSON telemetry, and automate checks.",
            priority="Medium",
            entry_priority="Medium",
            mid_priority="Medium",
            senior_priority="Low",
            action_guidance="Practice writing quick Python filters over auth/HTTP logs cleanly.",
            practice_idx=1,
            foundation_weight=32,
            senior_weight=65,
        ),
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-tech-tradeoffs"],
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "UI/UX Designer": [
        _topic(
            "fund-ux-heuristics",
            "Fundamentals",
            "Usability Heuristics, Information Architecture & Accessibility",
            "Apply Nielsen heuristics, WCAG color contrast, keyboard navigation, and clear visual hierarchy.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Audit an existing workflow for contrast, cognitive load, and error recovery.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=45,
        ),
        _topic(
            "core-ux-research-flows",
            "Core Engineering Concepts",
            "User Research Synthesis, Wireframing & Prototyping",
            "Turn user interviews and usability findings into validated flows, edge states, and interactive prototypes.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Explain how research evidence changed an early design direction in your work.",
            practice_idx=0,
            foundation_weight=22,
            senior_weight=28,
        ),
        _topic(
            "core-design-systems",
            "Core Engineering Concepts",
            "Design Systems, Tokens & Light/Dark Parity",
            "Design reusable component states, semantic tokens, responsive breakpoints, and engineering handoffs.",
            priority="Medium",
            entry_priority="Low",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Describe component token governance and developer collaboration edge cases.",
            practice_idx=2,
            foundation_weight=55,
            senior_weight=18,
        ),
        _topic(
            "proj-ux-case-study",
            "Projects and Practical Skills",
            "Portfolio Case Study Storytelling & Trade-Off Critique",
            "Present problem framing, constraints, iterations, usability metrics, and honest post-launch lessons.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Rehearse a 5-minute critique walkthrough focusing on decisions, not just mockups.",
            practice_idx=0,
            foundation_weight=35,
            senior_weight=15,
        ),
        _topic(
            "prep-ux-whiteboard",
            "Technical Interview Preparation",
            "Product Design Critique & Whiteboard Problem Solving",
            "Ask clarifying user/constraint questions before sketching solutions under interview time limits.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Complete a UI/UX Designer mock interview practicing structured design rationale.",
            practice_idx=3,
            foundation_weight=50,
            senior_weight=22,
        ),
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "Business Analyst": [
        _topic(
            "fund-ba-requirements",
            "Fundamentals",
            "Requirements Elicitation, BRDs/PRDs & User Stories",
            "Translate ambiguous stakeholder requests into testable acceptance criteria and scoped milestones.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Draft clear Given/When/Then acceptance criteria for a cross-team workflow.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=45,
        ),
        _topic(
            "core-ba-process-kpis",
            "Core Engineering Concepts",
            "Process Mapping (BPMN), Gap Analysis & Prioritization",
            "Model current vs future workflows, quantify ROI trade-offs, and prioritize backlogs under constraints.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Compare RICE / MoSCoW prioritization trade-offs for competing stakeholder asks.",
            practice_idx=2,
            foundation_weight=28,
            senior_weight=20,
        ),
        SHARED_TOPICS["db-sql-modeling"],
        _topic(
            "proj-ba-stakeholder-case",
            "Projects and Practical Skills",
            "Stakeholder Alignment & UAT Execution Case",
            "Demonstrate how you handled conflicting priorities, scope creep, and user acceptance verification.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Prepare one concrete example where analysis prevented costly rework.",
            practice_idx=0,
            foundation_weight=45,
            senior_weight=18,
        ),
        _topic(
            "prep-ba-case-clarity",
            "Technical Interview Preparation",
            "Structured Case Framing & Executive Communication",
            "Present data-backed recommendations concisely to non-technical and engineering partners alike.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Launch a Business Analyst mock round and review clarity & example depth.",
            practice_idx=3,
            foundation_weight=52,
            senior_weight=22,
        ),
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ],
    "HR Interview": [
        SHARED_TOPICS["hr-self-intro"],
        SHARED_TOPICS["hr-star-behavioral"],
        _topic(
            "hr-company-role-alignment",
            "HR and Behavioral Preparation",
            "Role Alignment, Strengths & Growth Areas",
            "Connect your genuine strengths and self-aware improvement areas directly to job expectations.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Frame one honest growth area with concrete steps you took to improve.",
            practice_idx=5,
            foundation_weight=18,
            senior_weight=35,
        ),
        _topic(
            "hr-team-conflict-ethics",
            "HR and Behavioral Preparation",
            "Team Collaboration, Ownership & Pressure Handling",
            "Articulate accountability during setbacks, disagreement resolution, and adaptability cleanly.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Practice delivering STAR ownership examples without blaming teammates.",
            practice_idx=0,
            foundation_weight=28,
            senior_weight=20,
        ),
        _topic(
            "hr-career-comp-questions",
            "HR and Behavioral Preparation",
            "Career Goals, Compensation & Questions for Interviewers",
            "Discuss compensation expectations professionally and prepare thoughtful role/team questions.",
            priority="Medium",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance="Prepare 3 specific questions about team goals, onboarding, and success criteria.",
            practice_idx=5,
            foundation_weight=48,
            senior_weight=25,
        ),
        SHARED_TOPICS["prep-delivery-cadence"],
        _topic(
            "hr-webcam-confidence",
            "Technical Interview Preparation",
            "Video Interview Poise & Camera Presence",
            "Keep calm pacing, steady framing, and structured closings during live video evaluations.",
            priority="Medium",
            entry_priority="Medium",
            mid_priority="Medium",
            senior_priority="Low",
            action_guidance="Run the Webcam Proctor guide and practice an HR mock session.",
            practice_idx=4,
            foundation_weight=56,
            senior_weight=60,
        ),
    ],
    "General Fresher Interview": [
        _topic(
            "fund-fresher-core-cs",
            "Fundamentals",
            "Core Programming, OOP & Basic SQL Refresh",
            "Solidify variables, functions, OOP principles, simple SQL joins, and debugging confidence.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Explain the 4 pillars of OOP and write basic SELECT/JOIN queries cleanly.",
            practice_idx=1,
            foundation_weight=10,
            senior_weight=45,
        ),
        _topic(
            "prog-fresher-problem-solving",
            "Programming",
            "Foundational Logic, Strings & Array Coding",
            "Practice breaking simple logic problems into step-by-step edge cases before coding.",
            priority="High",
            entry_priority="High",
            mid_priority="Medium",
            senior_priority="Medium",
            action_guidance="Walk aloud through input edge cases (empty array, duplicates) on 5 exercises.",
            practice_idx=1,
            foundation_weight=18,
            senior_weight=50,
        ),
        _topic(
            "proj-fresher-capstone",
            "Projects and Practical Skills",
            "Academic / Personal Project Walkthrough",
            "Explain what you built, why you chose your stack, challenges solved, and what you would improve next.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance="Summarize your main project in 90 seconds avoiding vague group-only credit.",
            practice_idx=0,
            foundation_weight=26,
            senior_weight=40,
        ),
        SHARED_TOPICS["prep-delivery-cadence"],
        SHARED_TOPICS["hr-self-intro"],
        SHARED_TOPICS["hr-star-behavioral"],
    ],
}


def _custom_topic_id(custom_track: str, suffix: str) -> str:
    """Derives deterministic, track-isolated custom topic IDs so distinct custom targets never collide."""
    normalized = str(custom_track or "").strip().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", normalized).strip("-")[:32] or "role"
    digest = hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:6]
    return f"custom-{slug}-{digest}-{suffix}"


def _build_custom_track_topics(custom_track: str) -> List[Dict[str, Any]]:
    """Builds a domain-sensible roadmap tailored to an arbitrary user-entered career track."""
    return [
        _topic(
            _custom_topic_id(custom_track, "foundations"),
            "Fundamentals",
            f"Core {custom_track} Concepts & Terminology",
            f"Consolidate essential terminology, day-to-day workflows, and core principles expected in {custom_track} interviews.",
            priority="High",
            entry_priority="High",
            mid_priority="High",
            senior_priority="Medium",
            action_guidance=f"List the top 5 core concepts a hiring panel probes for {custom_track}.",
            practice_idx=1,
            interview_role=custom_track,
            foundation_weight=10,
            senior_weight=45,
        ),
        _topic(
            _custom_topic_id(custom_track, "tooling"),
            "Core Engineering Concepts",
            f"{custom_track} Architecture, Tooling & Trade-Offs",
            f"Compare primary tools, reliability checks, and practical trade-offs used in production {custom_track} work.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance=f"Prepare clear explanations for why you choose one tool or design over another in {custom_track}.",
            practice_idx=2,
            interview_role=custom_track,
            foundation_weight=26,
            senior_weight=16,
        ),
        _topic(
            _custom_topic_id(custom_track, "case"),
            "Technical Interview Preparation",
            f"Scenario Debugging & Applied {custom_track} Case Study",
            f"Walk step-by-step through diagnosing failures, edge cases, and measurable constraints specific to {custom_track}.",
            priority="High",
            entry_priority="Medium",
            mid_priority="High",
            senior_priority="High",
            action_guidance=f"Launch a custom mock round for {custom_track} and practice structured reasoning aloud.",
            practice_idx=1,
            interview_role=custom_track,
            foundation_weight=40,
            senior_weight=18,
        ),
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-delivery-cadence"],
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["hr-self-intro"],
    ]


def _build_unset_track_topics() -> List[Dict[str, Any]]:
    """Minimal honest starter roadmap when Target Career Track is not yet configured."""
    return [
        SHARED_TOPICS["hr-self-intro"],
        SHARED_TOPICS["hr-star-behavioral"],
        SHARED_TOPICS["proj-defense-portfolio"],
        SHARED_TOPICS["prep-delivery-cadence"],
    ]


def get_all_catalog_topic_meta() -> Dict[str, Dict[str, Any]]:
    """Returns metadata for every statically defined topic ID (used for validation & history labels)."""
    meta: Dict[str, Dict[str, Any]] = {}
    for tid, t in SHARED_TOPICS.items():
        meta[tid] = t
    for topic_list in TRACK_SPECIFIC_TOPICS.values():
        for t in topic_list:
            meta[t["id"]] = t
    return meta


def is_valid_topic_id(topic_id: str) -> bool:
    """Validates incoming topic ID format and catalog membership cleanly."""
    cleaned = str(topic_id or "").strip()
    if not cleaned or len(cleaned) > 100:
        return False
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", cleaned):
        return False
    if cleaned in get_all_catalog_topic_meta():
        return True
    if cleaned.startswith("custom-"):
        return True
    return False


def _format_topic_for_level(
    raw_topic: Dict[str, Any],
    tier: Optional[str],
    interview_role: str,
    status_value: str,
    updated_at: Optional[str],
) -> Dict[str, Any]:
    effective_tier = tier or "mid"
    priority = raw_topic["_tierPriority"].get(effective_tier, raw_topic["priority"])
    tier_note = raw_topic["_tierNote"].get(effective_tier)
    description = raw_topic["description"]
    if tier_note:
        description = f"{description} {tier_note}"

    return {
        "id": raw_topic["id"],
        "category": raw_topic["category"],
        "title": raw_topic["title"],
        "description": description,
        "priority": priority,
        "status": status_value,
        "actionGuidance": raw_topic["actionGuidance"],
        "practiceModuleIdx": raw_topic["practiceModuleIdx"],
        "practiceModuleLabel": raw_topic["practiceModuleLabel"],
        "interviewRole": raw_topic["interviewRole"] or interview_role,
        "updatedAt": updated_at,
    }


def _sort_topics_for_tier(topics_with_meta: List[Tuple[Dict[str, Any], Dict[str, Any]]], tier: Optional[str]) -> List[Dict[str, Any]]:
    """Orders topics logically: beginners get foundation-first ordering; seniors get architecture/impact first."""
    cat_index = {name: idx for idx, name in enumerate(CATEGORY_ORDER)}

    def sort_key(pair: Tuple[Dict[str, Any], Dict[str, Any]]) -> Tuple[int, int, int]:
        formatted, raw = pair
        if tier == "entry":
            # Entry-level learners see Foundations & High-priority fundamentals first
            return (
                cat_index.get(formatted["category"], 99),
                PRIORITY_RANK.get(formatted["priority"], 1),
                raw.get("_foundationWeight", 50),
            )
        if tier == "senior":
            # Senior learners prioritize High-priority architecture/leadership before basics
            return (
                PRIORITY_RANK.get(formatted["priority"], 1),
                raw.get("_seniorWeight", 50),
                cat_index.get(formatted["category"], 99),
            )
        return (
            cat_index.get(formatted["category"], 99),
            PRIORITY_RANK.get(formatted["priority"], 1),
            raw.get("_foundationWeight", 50),
        )

    return [pair[0] for pair in sorted(topics_with_meta, key=sort_key)]


def compute_recommended_next(topics: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Selects next uncompleted topic deterministically: active in_progress first, else highest priority."""
    in_progress = [t for t in topics if t["status"] == "in_progress"]
    if in_progress:
        in_progress_sorted = sorted(in_progress, key=lambda t: PRIORITY_RANK.get(t["priority"], 1))
        return in_progress_sorted[0]

    not_started = [t for t in topics if t["status"] == "not_started"]
    if not_started:
        not_started_sorted = sorted(not_started, key=lambda t: PRIORITY_RANK.get(t["priority"], 1))
        return not_started_sorted[0]

    return None


PILLAR_PRACTICE_MAPPING: Dict[str, Dict[str, Any]] = {
    "correctness": {
        "pillarLabel": "Technical Correctness",
        "practiceModuleIdx": 1,
        "practiceModuleLabel": PRACTICE_MODULES[1],
        "categories": ["Programming", "Core Engineering Concepts", "Fundamentals"],
        "guidance": "Review core definitions, edge cases, and explain algorithms aloud using structured step-by-step reasoning.",
    },
    "depth": {
        "pillarLabel": "Engineering Depth",
        "practiceModuleIdx": 2,
        "practiceModuleLabel": PRACTICE_MODULES[2],
        "categories": ["Core Engineering Concepts", "Databases", "Technical Interview Preparation"],
        "guidance": "Drill runtime internals, scalability trade-offs, bottlenecks, and failure-mode mitigations.",
    },
    "clarity": {
        "pillarLabel": "Articulation & Clarity",
        "practiceModuleIdx": 3,
        "practiceModuleLabel": PRACTICE_MODULES[3],
        "categories": ["Technical Interview Preparation", "HR and Behavioral Preparation"],
        "guidance": "Lead with a direct thesis sentence, keep answers structured, and replace filler pauses with clean transitions.",
    },
    "examples": {
        "pillarLabel": "Examples & Evidence",
        "practiceModuleIdx": 0,
        "practiceModuleLabel": PRACTICE_MODULES[0],
        "categories": ["Projects and Practical Skills", "HR and Behavioral Preparation"],
        "guidance": "Anchor claims in concrete project ownership, STAR structure, and measurable before/after outcomes.",
    },
}


def map_rubric_pillar_to_practice(
    pillar_key: str,
    score: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Maps a weak or specified rubric dimension to actionable Practice & Learn and roadmap guidance."""
    norm_key = str(pillar_key or "").strip().lower()
    mapping = PILLAR_PRACTICE_MAPPING.get(norm_key)
    if not mapping:
        return None
    return {
        "pillarKey": norm_key,
        "pillarLabel": mapping["pillarLabel"],
        "score": round(float(score), 1) if isinstance(score, (int, float)) else None,
        "practiceModuleIdx": mapping["practiceModuleIdx"],
        "practiceModuleLabel": mapping["practiceModuleLabel"],
        "recommendedCategories": list(mapping["categories"]),
        "guidance": mapping["guidance"],
    }


def map_topic_to_roadmap_topics(
    weak_topic: str,
    roadmap_topics: List[Dict[str, Any]],
    limit: int = 3,
) -> List[Dict[str, Any]]:
    """Matches an interview weakness topic to relevant roadmap topics using normalized keyword overlap."""
    cleaned = str(weak_topic or "").strip().lower()
    if not cleaned or not roadmap_topics:
        return []
    tokens = {tok for tok in re.findall(r"[a-z0-9]{3,}", cleaned) if tok not in {"and", "the", "for", "with"}}
    if not tokens:
        return []

    scored = []
    for topic in roadmap_topics:
        hay = f"{topic.get('title', '')} {topic.get('category', '')} {topic.get('description', '')}".lower()
        hits = sum(1 for tok in tokens if tok in hay)
        if hits > 0:
            scored.append((hits, topic))
    scored.sort(key=lambda item: item[0], reverse=True)
    return [item[1] for item in scored[:max(1, int(limit or 3))]]


def _analyze_interview_history(
    interviews: Optional[List[Dict[str, Any]]],
) -> Dict[str, Any]:
    """Summarizes completed non-demo interviews (topics & rubric pillars) for safe roadmap personalization."""
    completed = []
    for iv in interviews or []:
        if not isinstance(iv, dict):
            continue
        if iv.get("is_demo") or iv.get("interview_mode") == "demo":
            continue
        score = iv.get("overall_score")
        if not isinstance(score, (int, float)):
            score = iv.get("overallScore")
        if isinstance(score, (int, float)):
            completed.append(iv)

    if not completed:
        return {
            "completedCount": 0,
            "averageScore": None,
            "personalized": False,
            "weakKeywords": set(),
            "weakTopicScores": {},
            "weakPillarCategories": set(),
            "isWeakOverall": False,
            "isStrong": False,
        }

    avg_score = round(sum(float(iv.get("overall_score") if iv.get("overall_score") is not None else iv.get("overallScore")) for iv in completed) / len(completed), 1)
    weak_keywords = set()
    weak_topic_scores: Dict[str, float] = {}
    weak_pillar_categories = set()

    for iv in completed:
        report = iv.get("report") if isinstance(iv.get("report"), dict) else {}
        inv_score = float(iv.get("overall_score") if iv.get("overall_score") is not None else (iv.get("overallScore") or 0))
        if inv_score < 70:
            role_text = str(iv.get("role") or "").lower()
            if role_text:
                weak_keywords.update(w for w in role_text.split() if len(w) > 3)

        for wk in (iv.get("weaknesses") or report.get("weaknesses") or []):
            if isinstance(wk, dict):
                tname = str(wk.get("topic") or "").strip()
                tscore = wk.get("averageScore")
                if tname:
                    weak_keywords.update(w for w in re.findall(r"[a-z0-9]{3,}", tname.lower()))
                    if isinstance(tscore, (int, float)):
                        weak_topic_scores[tname.lower()] = min(weak_topic_scores.get(tname.lower(), 100.0), float(tscore))
            elif wk:
                weak_keywords.update(w for w in str(wk).lower().split() if len(w) > 3)

        topic_scores = iv.get("topicScores") or report.get("topicScores") or {}
        if isinstance(topic_scores, dict):
            for tname, tscore in topic_scores.items():
                if isinstance(tscore, (int, float)) and float(tscore) < 70:
                    cleaned_t = str(tname or "").strip().lower()
                    if cleaned_t:
                        weak_keywords.update(w for w in re.findall(r"[a-z0-9]{3,}", cleaned_t))
                        weak_topic_scores[cleaned_t] = min(weak_topic_scores.get(cleaned_t, 100.0), float(tscore))

        metrics = iv.get("metrics") or report.get("metrics") or {}
        if isinstance(metrics, dict):
            for pkey in PILLAR_PRACTICE_MAPPING:
                pval = metrics.get(pkey)
                if isinstance(pval, (int, float)) and float(pval) < 70:
                    mapped = map_rubric_pillar_to_practice(pkey, pval)
                    if mapped:
                        weak_pillar_categories.update(mapped["recommendedCategories"])

    is_weak_overall = avg_score < 70 or (len(completed) >= 2 and sum(1 for iv in completed if float(iv.get("overall_score") if iv.get("overall_score") is not None else iv.get("overallScore")) < 70) >= 2)
    is_strong_overall = len(completed) >= 2 and avg_score >= 80

    return {
        "completedCount": len(completed),
        "averageScore": avg_score,
        "personalized": True,
        "weakKeywords": weak_keywords,
        "weakTopicScores": weak_topic_scores,
        "weakPillarCategories": weak_pillar_categories,
        "isWeakOverall": is_weak_overall,
        "isStrong": is_strong_overall,
    }


def _compute_preparation_stage(
    total_count: int,
    completed_count: int,
    in_progress_count: int,
    completion_pct: int,
) -> str:
    """Computes human-readable preparation stage from real topic counts."""
    if total_count == 0 or (completed_count == 0 and in_progress_count == 0):
        return "Not Started"
    if completion_pct >= 100:
        return "Completed"
    if completion_pct >= 70:
        return "Interview Ready"
    if completion_pct >= 30:
        return "Building Momentum"
    return "Getting Started"


def build_preparation_roadmap(
    user: Dict[str, Any],
    saved_progress_rows: List[Dict[str, Any]],
    interviews: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Combines the student's profile track/level with persisted DB topic statuses.
    Guarantees:
    - Real persisted completion %, never fabricated.
    - Track/level switches reconcile matching topics and expose off-track preserved history.
    """
    track_info = normalize_target_track(user.get("target_role") or user.get("targetRole"))
    level_info = normalize_experience_level(user.get("level"))

    saved_by_id: Dict[str, Dict[str, Any]] = {}
    for row in saved_progress_rows or []:
        tid = row.get("topic_id")
        if tid:
            saved_by_id[tid] = row

    if not track_info["isSet"]:
        raw_topics = _build_unset_track_topics()
        interview_role = "General Fresher Interview"
    elif track_info["isCustom"]:
        raw_topics = _build_custom_track_topics(track_info["displayTrack"])
        interview_role = track_info["displayTrack"]
    else:
        canonical = track_info["matchedCanonical"]
        raw_topics = TRACK_SPECIFIC_TOPICS.get(canonical, TRACK_SPECIFIC_TOPICS["Software Developer"])
        interview_role = canonical

    history_signals = _analyze_interview_history(interviews)
    formatted_pairs: List[Tuple[Dict[str, Any], Dict[str, Any]]] = []
    active_ids = set()
    for raw in raw_topics:
        tid = raw["id"]
        active_ids.add(tid)
        saved_row = saved_by_id.get(tid)
        status_val = (saved_row or {}).get("status") or "not_started"
        if status_val not in VALID_PREPARATION_STATUSES:
            status_val = "not_started"
        updated_at = (saved_row or {}).get("updated_at")
        formatted = _format_topic_for_level(
            raw_topic=raw,
            tier=level_info["tier"],
            interview_role=interview_role,
            status_value=status_val,
            updated_at=updated_at,
        )
        if history_signals["personalized"] and formatted["status"] != "completed":
            topic_text = f"{formatted.get('title', '')} {formatted.get('category', '')}".lower()
            keyword_hit = any(kw in topic_text for kw in history_signals["weakKeywords"])
            matched_topic_score = None
            for wt_name, wt_score in history_signals.get("weakTopicScores", {}).items():
                wt_tokens = [tok for tok in re.findall(r"[a-z0-9]{3,}", wt_name) if tok not in {"and", "the", "for", "with"}]
                if wt_tokens and any(tok in topic_text for tok in wt_tokens):
                    matched_topic_score = wt_score
                    break
            pillar_hit = formatted.get("category") in history_signals.get("weakPillarCategories", set())
            if matched_topic_score is not None:
                formatted["priority"] = "High"
                formatted["performanceSignal"] = "weakness"
                formatted["improvementReason"] = (
                    f"Targeted from your interview topic breakdown ({round(matched_topic_score)}% score)."
                )
            elif history_signals["isWeakOverall"] or keyword_hit or pillar_hit:
                formatted["priority"] = "High"
                formatted["performanceSignal"] = "weakness"
                formatted["improvementReason"] = (
                    f"Prioritized based on your recent interview performance ({history_signals['averageScore']}% average)."
                )
            elif history_signals["isStrong"] and any(
                kw in formatted["category"].lower() for kw in ("technical", "behavioral", "communication")
            ):
                formatted["performanceSignal"] = "strength"
            else:
                formatted["performanceSignal"] = "neutral"
        else:
            formatted["performanceSignal"] = "neutral"
        formatted_pairs.append((formatted, raw))

    ordered_topics = _sort_topics_for_tier(formatted_pairs, level_info["tier"])

    # Group into categories in canonical category order
    categories_map: Dict[str, List[Dict[str, Any]]] = {}
    for t in ordered_topics:
        categories_map.setdefault(t["category"], []).append(t)

    categories = []
    for cat_name in CATEGORY_ORDER:
        cat_topics = categories_map.get(cat_name)
        if not cat_topics:
            continue
        completed_cat = sum(1 for t in cat_topics if t["status"] == "completed")
        in_prog_cat = sum(1 for t in cat_topics if t["status"] == "in_progress")
        categories.append({
            "name": cat_name,
            "totalCount": len(cat_topics),
            "completedCount": completed_cat,
            "inProgressCount": in_prog_cat,
            "topics": cat_topics,
        })

    if level_info["tier"] == "senior":
        categories.sort(
            key=lambda c: (
                0 if any(t["priority"] == "High" for t in c["topics"]) else 1,
                CATEGORY_ORDER.index(c["name"]) if c["name"] in CATEGORY_ORDER else 99,
            )
        )

    total_count = len(ordered_topics)
    completed_count = sum(1 for t in ordered_topics if t["status"] == "completed")
    in_progress_count = sum(1 for t in ordered_topics if t["status"] == "in_progress")
    not_started_count = sum(1 for t in ordered_topics if t["status"] == "not_started")
    high_priority_pending_count = sum(
        1 for t in ordered_topics if t["priority"] == "High" and t["status"] != "completed"
    )
    completion_pct = round((completed_count / total_count) * 100) if total_count > 0 else 0
    preparation_stage = _compute_preparation_stage(
        total_count, completed_count, in_progress_count, completion_pct
    )

    recommended_next = compute_recommended_next(ordered_topics)

    # Collect preserved user progress from topics not present in the active roadmap
    catalog_meta = get_all_catalog_topic_meta()
    preserved_other: List[Dict[str, Any]] = []
    for row in saved_progress_rows or []:
        tid = row.get("topic_id")
        st = row.get("status")
        if tid and tid not in active_ids and st in ("in_progress", "completed"):
            meta = catalog_meta.get(tid)
            snap = row.get("track_snapshot")
            if meta:
                title = meta["title"]
                category = meta["category"]
            elif tid.startswith("custom-") and snap:
                if tid.endswith("-foundations"):
                    title = f"Core {snap} Concepts & Terminology"
                    category = "Fundamentals"
                elif tid.endswith("-tooling"):
                    title = f"{snap} Architecture, Tooling & Trade-Offs"
                    category = "Core Engineering Concepts"
                elif tid.endswith("-case"):
                    title = f"Scenario Debugging & Applied {snap} Case Study"
                    category = "Technical Interview Preparation"
                else:
                    title = f"{snap} Topic"
                    category = "Previous Track"
            else:
                title = tid.replace("-", " ").replace("_", " ").title()
                category = "Previous Track"

            preserved_other.append({
                "topicId": tid,
                "title": title,
                "category": category,
                "status": st,
                "trackSnapshot": snap,
                "levelSnapshot": row.get("level_snapshot"),
                "updatedAt": row.get("updated_at"),
            })

    return {
        "userId": user.get("id"),
        "targetTrack": track_info["displayTrack"],
        "matchedCanonicalTrack": track_info["matchedCanonical"],
        "isCustomTrack": track_info["isCustom"],
        "isTrackSet": track_info["isSet"],
        "experienceLevel": level_info["displayLevel"],
        "normalizedLevel": level_info["tier"],
        "isLevelSet": level_info["isSet"],
        "summary": {
            "totalTopics": total_count,
            "completedCount": completed_count,
            "inProgressCount": in_progress_count,
            "notStartedCount": not_started_count,
            "highPriorityPendingCount": high_priority_pending_count,
            "completionPct": completion_pct,
            "preparationStage": preparation_stage,
            "allCompleted": total_count > 0 and completed_count == total_count,
        },
        "interviewHistory": {
            "completedCount": history_signals["completedCount"],
            "averageScore": history_signals["averageScore"],
            "personalized": history_signals["personalized"],
        },
        "recommendedNext": recommended_next,
        "categories": categories,
        "topics": ordered_topics,
        "preservedOtherProgress": preserved_other,
    }
