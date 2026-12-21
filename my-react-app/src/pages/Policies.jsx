import { Helmet } from "react-helmet-async"
import { Link, useLocation } from "react-router-dom"
import { DEFAULT_SOCIAL_IMAGE, getRouteSeoMeta, normalizePathname } from "../utils/seo"
import "../styles/pages/policies.css"

const POLICY_NAV = [
  { path: "/privacy", label: "Privacy Policy" },
  { path: "/editorial-policy", label: "Editorial Policy" },
  { path: "/disclaimer", label: "Disclaimer" },
  { path: "/terms", label: "Terms & Conditions" }
]

const POLICY_PAGES = {
  "/privacy": {
    eyebrow: "Privacy & data protection",
    heading: "Privacy Policy",
    intro: "How StartupFlash handles contact inquiries, newsletter subscriptions, cookies, and reader privacy.",
    sections: [
      {
        eyebrow: "Information we collect",
        title: "Limited voluntary information",
        paragraphs: [
          "StartupFlash respects your privacy and is committed to protecting any information you share with us.",
          "We may collect limited personal information such as your name or email address when you voluntarily provide it, for example through contact forms, story submissions, or newsletter subscriptions. This information is used only to communicate with you, review editorial submissions, or improve our services."
        ]
      },
      {
        eyebrow: "Data stewardship",
        title: "No sale of personal data",
        paragraphs: [
          "We do not sell, trade, or rent user data to third parties. Basic analytics tools may be used to understand website traffic and reader engagement for publication improvement purposes.",
          "Third-party services, including advertising partners, may use cookies or similar technologies. You can choose to disable cookies through your browser settings at any time.",
          "By using StartupFlash, you agree to the collection and use of information in accordance with this Privacy Policy."
        ],
        action: { label: "Contact privacy team", to: "/contact" }
      }
    ]
  },
  "/editorial-policy": {
    eyebrow: "Newsroom standards",
    heading: "Editorial Policy",
    intro: "Our journalistic standards for original reporting, source verification, editorial independence, and timely corrections.",
    sections: [
      {
        eyebrow: "Accuracy & verification",
        title: "Fact-checking and source transparency",
        paragraphs: [
          "StartupFlash follows editorial standards focused on accuracy, original reporting, source verification, and timely updates across startup news, founder profiles, and funding coverage.",
          "Our newsroom reviews company announcements, regulatory filings, and founder-provided details before publication to prioritize factual clarity over hype."
        ],
        action: { label: "Learn about StartupFlash", to: "/about-us" }
      },
      {
        eyebrow: "Corrections & independence",
        title: "Prompt corrections and clear sponsorship separation",
        paragraphs: [
          "We strive to provide reliable startup news, founder stories, and funding updates. If factual errors are identified after publication, we review and update the story promptly.",
          "Sponsored coverage and advertising partnerships are kept distinct from independent editorial reporting. For corrections, feedback, or newsroom questions, contact our editorial team directly."
        ],
        action: { label: "Contact the newsroom", to: "/contact" }
      }
    ]
  },
  "/disclaimer": {
    eyebrow: "Important notice",
    heading: "Disclaimer",
    intro: "Clarifications on informational reporting, non-advisory coverage, and external links across StartupFlash.",
    sections: [
      {
        eyebrow: "Informational reporting",
        title: "No financial, investment, or legal advice",
        paragraphs: [
          "The information published on StartupFlash is provided for general informational and journalistic purposes only. While we strive to ensure accuracy and reliability, we make no representations or warranties regarding the completeness, timeliness, or suitability of the information provided.",
          "StartupFlash does not provide financial, legal, tax, or investment advice. Any action you take based on funding news, market commentary, or company analysis available on this website is strictly at your own risk."
        ]
      },
      {
        eyebrow: "Liability & external sites",
        title: "Third-party references and limitations",
        paragraphs: [
          "StartupFlash will not be liable for any losses or damages arising from the use of our website or reliance on the information published.",
          "External links may be included for reference and source attribution. We do not control or take responsibility for the content, availability, policies, or practices of third-party websites."
        ],
        action: { label: "Read our Editorial Policy", to: "/editorial-policy" }
      }
    ]
  },
  "/terms": {
    eyebrow: "Platform rules",
    heading: "Terms & Conditions",
    intro: "The terms governing access to StartupFlash articles, brand assets, story submissions, and reader conduct.",
    sections: [
      {
        eyebrow: "Intellectual property",
        title: "Acceptable use and content ownership",
        paragraphs: [
          "By accessing and using StartupFlash, you agree to comply with these Terms & Conditions.",
          "All content published on this website, including editorial text, graphics, and logos, is the intellectual property of StartupFlash unless otherwise stated. Unauthorized bulk scraping, reproduction, or redistribution of content without permission is prohibited."
        ]
      },
      {
        eyebrow: "Reader conduct & updates",
        title: "Lawful use and policy revisions",
        paragraphs: [
          "Users agree not to use the website for unlawful purposes, automated abuse, or in any way that could impair the availability or security of StartupFlash and its readers.",
          "StartupFlash reserves the right to modify, update, or discontinue any part of the website or these terms at any time without prior notice. Continued use of the website constitutes acceptance of any updates made to these Terms & Conditions."
        ],
        action: { label: "View Privacy Policy", to: "/privacy" }
      }
    ]
  }
}

function Policies() {
  const location = useLocation()
  const activePath = normalizePathname(location.pathname)
  const policy = POLICY_PAGES[activePath] || POLICY_PAGES["/privacy"]
  const seo = getRouteSeoMeta(POLICY_PAGES[activePath] ? activePath : "/privacy")

  return (
    <main className="policies-page">
      <Helmet>
        <title>{seo.title}</title>
        <meta name="description" content={seo.description} />
        <meta name="robots" content={seo.robots} />
        <link rel="canonical" href={seo.canonicalUrl} />
        <meta property="og:type" content={seo.ogType} />
        <meta property="og:title" content={seo.title} />
        <meta property="og:description" content={seo.description} />
        <meta property="og:url" content={seo.canonicalUrl} />
        <meta property="og:image" content={DEFAULT_SOCIAL_IMAGE} />
        <meta name="twitter:title" content={seo.title} />
        <meta name="twitter:description" content={seo.description} />
      </Helmet>

      <div className="policies-page__inner">
        <header className="policies-page__hero">
          <div>
            <p className="policies-page__eyebrow">{policy.eyebrow}</p>
            <h1>{policy.heading}</h1>
            <p>{policy.intro}</p>
          </div>
          <nav className="policies-page__index" aria-label="Policy pages">
            <span>StartupFlash policies</span>
            {POLICY_NAV.map((item, index) => (
              <Link
                key={item.path}
                to={item.path}
                className={activePath === item.path ? "active" : undefined}
                aria-current={activePath === item.path ? "page" : undefined}
              >
                <strong>{String(index + 1).padStart(2, "0")}</strong>
                {item.label}
              </Link>
            ))}
          </nav>
        </header>

        <div className="policies-page__body">
          {policy.sections.map((section, index) => (
            <section className="policy-section" key={section.title}>
              <div className="policy-section__number">
                {String(index + 1).padStart(2, "0")}
              </div>
              <div>
                <p className="policy-section__eyebrow">{section.eyebrow}</p>
                <h2>{section.title}</h2>
                {section.paragraphs.map((text) => (
                  <p key={text}>{text}</p>
                ))}
                {section.action && (
                  <Link className="policy-section__link" to={section.action.to}>
                    {section.action.label}
                  </Link>
                )}
              </div>
            </section>
          ))}
        </div>

        <footer className="policies-page__footer">
          <span>Questions about our newsroom standards or policies?</span>
          <Link to="/contact">Contact StartupFlash</Link>
        </footer>
      </div>
    </main>
  )
}

export default Policies
