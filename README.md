# InterviewIQ – AI-Powered Mock Interview Platform

## About the Project
InterviewIQ is an AI-powered mock interview platform designed to help students, graduates, and job seekers prepare effectively for technical and HR job interviews. Users can practice realistic interview sessions through voice or text input, receive instant AI-based evaluations on their answers, review detailed performance reports, identify their weak areas, and systematically improve their skills and confidence.

## Key Features
* **Interactive Mock Interviews:** Practice technical and HR interviews using real-time speech recognition (voice input) or standard text input with spoken AI prompts.
* **Role-Based Question Banks:** Calibrated questions across 13 job tracks, including Software Developer, Full Stack, Python, Java, Data Analyst, Data Scientist, AI/ML, Cybersecurity, UI/UX, Business Analyst, and HR.
* **Customizable Difficulty & Duration:** Tailor sessions to 4 experience tiers (Internship/Fresher, Junior, Mid-Level, Senior) and flexible durations (5, 15, 30, or 45 minutes).
* **Resume-Based Personalization:** Upload resumes in PDF or DOCX format to automatically generate questions tailored to your skills and projects.
* **Multi-Factor AI Evaluation:** Automated answer scoring across technical correctness (40%), conceptual depth (25%), practical examples (20%), and communication clarity (15%).
* **Detailed Feedback Reports:** Instant scorecards with question-by-question analysis, highlighted strengths, areas for improvement, and ideal sample answers.
* **Communication Telemetry:** Real-time feedback on speaking pace (words per minute), vocal filler words, hesitation pauses, and camera presence.
* **Weak-Topic Practice & Tracking:** Automated categorization of weak concepts into targeted study plans with interview history and progress tracking over time.
* **Secure Authentication:** Account management with encrypted passwords (bcrypt), JWT sessions, and 6-digit OTP password reset via email.

## Technology Stack
* **Frontend:** Vanilla JavaScript (ES6+ Modules), HTML5, CSS3, Vite
* **Web APIs & Libraries:** Web Speech API (Speech Recognition & Synthesis), MediaDevices API, MediaPipe Vision, PDF.js, Mammoth.js, Lucide Icons
* **Backend:** Python, FastAPI, Uvicorn (ASGI), Pydantic
* **AI & NLP:** Sentence-Transformers (Semantic Embeddings), scikit-learn, NumPy, OpenAI API integration
* **Database:** MySQL (Production with SQLAlchemy connection pooling), SQLite (Development fallback)
* **Security & Auth:** bcrypt, PyJWT, Python secrets, SMTP email verification
* **Testing:** Pytest, pytest-asyncio, HTTPX
