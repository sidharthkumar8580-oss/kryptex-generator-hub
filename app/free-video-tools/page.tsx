import Link from 'next/link';

const freeTools = [
  {
    name: 'Bing Video Creator',
    tag: 'FREE STANDARD GENERATION',
    description: 'Text prompt se short AI video with audio. Standard speed free hai; Fast speed ke liye Rewards points ya promotional credits lag sakte hain.',
    details: ['Short clips (official page currently describes 8 seconds)', 'Mobile: Bing app ke Video Creator section se', 'Personal Microsoft account required'],
    href: 'https://www.microsoft.com/en-us/bing/features/Bing-video-creator',
    button: 'Open Bing Video Creator'
  },
  {
    name: 'Google Vids',
    tag: 'FREE AI VIDEO CREATION',
    description: 'Google account se AI video scenes banao aur unhe ek project mein arrange/edit karo. Free access aur feature limits account/region ke hisaab se badal sakte hain.',
    details: ['AI-generated video scenes', '1080p video generation announced at no cost', 'Creation/editing currently desktop-first; mobile par viewing supported'],
    href: 'https://vids.new',
    button: 'Open Google Vids'
  }
];

export default function FreeVideoToolsPage() {
  return (
    <main className="free-video-page">
      <section className="free-video-shell">
        <div className="free-video-top">
          <div>
            <div className="eyebrow"><span className="kicker-dot" /> KRYPTEX CREATOR DIRECTORY</div>
            <h1>Free AI Video <span className="gradient-text">Tools.</span></h1>
            <p>Verified free options ki list. Tool ke official page par jaakar apne account se video generate karo.</p>
          </div>
          <Link href="/" className="studio-back">← Dashboard</Link>
        </div>
        <div className="free-video-notice"><b>Free ka matlab unlimited nahi hota.</b> Daily limits, credits, queue, watermark aur region availability badal sakti hai. Kisi bhi tool par generation start karne se pehle uski current free allowance check kar lena.</div>
        <div className="free-video-cards">
          {freeTools.map((tool, index) => (
            <article className="free-video-card" key={tool.name}>
              <div className="free-video-card-head"><span className="free-video-number">0{index + 1}</span><span className="free-video-tag">{tool.tag}</span></div>
              <h2>{tool.name}</h2>
              <p>{tool.description}</p>
              <ul>{tool.details.map((detail) => <li key={detail}>{detail}</li>)}</ul>
              <a className="button-primary free-video-button" href={tool.href} target="_blank" rel="noopener noreferrer">{tool.button} ↗</a>
            </article>
          ))}
        </div>
        <div className="free-video-footer-note">This directory links to the providers’ official websites. Kryptex does not own these services and cannot guarantee their free limits or availability. Never share your password or payment details with unofficial pages.</div>
      </section>
    </main>
  );
}
