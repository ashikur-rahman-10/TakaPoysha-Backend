import "dotenv/config";
import { readFile } from "node:fs/promises";
import { MongoClient } from "mongodb";

const old = JSON.parse(await readFile(new URL("./old-projects.json", import.meta.url), "utf8"));

const data = {
    profile: [{
        name: "Md. Ashikur Rahman",
        role: "IT Support Executive & MERN Developer",
        about: "IT Support Executive with nearly 2 years of experience in IT operations and end-user support, managing 200+ devices. I also build web apps with the MERN stack.",
        email: "ashikur.rahman3912@gmail.com",
        github: "https://github.com/ashikur-rahman-10",
        linkedin: "https://www.linkedin.com/in/ashikur404",
        facebook: "https://www.facebook.com/ashik.xuvo.0",
    }],
    experience: [
        { title: "Executive (IT)", company: "Labaid Ltd. (Diagnostics), Corporate Office", period: "November 2025 – Present", from: "2025-11", description: "Support 200+ IT devices, 32 branches remotely and a 40-desktop call center. Handle IT assets, procurement, vendors and CCTV." },
        { title: "Executive (IT)", company: "Labaid Ltd. (Diagnostics), Kalabagan Branch", period: "June 2025 – October 2025", from: "2025-06", description: "Resolved hardware, software, printer and network issues, and maintained IT assets and documentation." },
        { title: "Intern (IT Support Engineer)", company: "BRAC Technology Program", period: "December 2024 – June 2025", from: "2024-12", description: "Provided IT support to VIP and end users at BRAC Head Office." },
    ],
    skills: ["React.js", "Node.js", "Express.js", "MongoDB", "Firebase", "JavaScript", "Tailwind CSS", "Bootstrap", "HTML5", "CSS3", "Git/GitHub", "REST APIs", "Windows administration", "Hardware troubleshooting", "Networking", "Remote support", "IT asset management", "Procurement", "CCTV"].map((title) => ({ title })),
    projects: old.map((p) => ({ title: p.projectName, description: p.details, tech: p.technologies.join(", "), link: p.websiteLink, image: p.thumbnail })).reverse(),
};

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db("portfolio");
for (const [name, docs] of Object.entries(data)) {
    if (await db.collection(name).countDocuments()) console.log(`${name}: already has data, skipped`);
    else {
        await db.collection(name).insertMany(docs);
        console.log(`${name}: added ${docs.length}`);
    }
}
await client.close();
