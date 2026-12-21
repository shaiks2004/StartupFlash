import { Link } from "react-router-dom"
import { useCategories } from "../hooks/useCategories"
import "../styles/components/footer.css"

const FALLBACK_SECTIONS = [
  { name: "Funding", slug: "funding" },
  { name: "Founders", slug: "founders" },
  { name: "Companies", slug: "companies" }
]

function Footer() {
  const { categories } = useCategories()
  const sections = categories.length > 0 ? categories : FALLBACK_SECTIONS

  return (
    <footer className="footer">
      <div className="footer-top">
        <div className="footer-brand">
          <h2>StartupFlash</h2>
          <p>
            Premium startup journalism. Funding intelligence, founder stories,
            and market-shaping analysis.
          </p>
        </div>

        <div className="footer-links">
          <div>
            <h4>Sections</h4>
            {sections.map((category) => (
              <Link
                key={category.id || category.slug}
                to={`/category/${encodeURIComponent(category.slug)}`}
              >
                {category.name}
              </Link>
            ))}
          </div>

          <div>
            <h4>Company</h4>
            <Link to="/about-us">About Us</Link>
            <Link to="/contact">Contact</Link>
            <Link to="/editorial-policy">Editorial Policy</Link>
            <Link to="/advertise">Advertise</Link>
            <Link to="/get-featured">Get Featured</Link>
          </div>

          <div>
            <h4>Social</h4>
            <a href="https://twitter.com/startup_flash" target="_blank" rel="noopener noreferrer">
              Twitter
            </a>
            <a href="https://www.linkedin.com/company/startupflash" target="_blank" rel="noopener noreferrer">
              LinkedIn
            </a>
            <a href="https://www.instagram.com/startup_flash/?hl=en" target="_blank" rel="noopener noreferrer">
              Instagram
            </a>
          </div>
        </div>
      </div>

      <div className="footer-bottom">
        <p>© 2026 StartupFlash. All rights reserved.</p>
        <div>
          <Link to="/privacy">Privacy Policy</Link>
          <Link to="/disclaimer">Disclaimer</Link>
          <Link to="/terms">Terms &amp; Conditions</Link>
        </div>
      </div>
    </footer>
  )
}

export default Footer
