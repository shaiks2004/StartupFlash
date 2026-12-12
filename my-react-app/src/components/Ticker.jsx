import "../styles/components/ticker.css"

function Ticker({ items = [] }) {
  const repeated = items.length ? [...items, ...items] : []

  return (
    <div className="ticker" aria-label="Latest articles">
      <div className="ticker-inner">
        <div className="ticker-heading">
          LATEST
        </div>

        <div className="ticker-scroll">
          <div className="ticker-track">
            {repeated.map((item, index) => (
              <span
                key={`${item}-${index}`}
                className="ticker-item"
              >
                <span className="ticker-circle" />
                {item || "Untitled story"}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export default Ticker
