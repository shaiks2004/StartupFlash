import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import ConfirmDialog from "../../components/cms/ConfirmDialog"

function CmsTaxonomyPage() {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { hasPermission } = useAuth()

  const canManageCategories = hasPermission("categories.manage")
  const canManageTags = hasPermission("tags.manage")

  const [categories, setCategories] = useState([])
  const [tags, setTags] = useState([])
  const [loading, setLoading] = useState(true)

  const [catName, setCatName] = useState("")
  const [catSlug, setCatSlug] = useState("")
  const [catDesc, setCatDesc] = useState("")
  const [creatingCat, setCreatingCat] = useState(false)

  const [editCat, setEditCat] = useState(null)
  const [editCatName, setEditCatName] = useState("")
  const [editCatSlug, setEditCatSlug] = useState("")
  const [editCatDesc, setEditCatDesc] = useState("")
  const [savingCat, setSavingCat] = useState(false)

  const [tagName, setTagName] = useState("")
  const [tagSlug, setTagSlug] = useState("")
  const [creatingTag, setCreatingTag] = useState(false)

  const loadTaxonomy = useCallback(async () => {
    setLoading(true)
    try {
      const [catList, tagList] = await Promise.all([
        cmsApi.listCategories(),
        cmsApi.listTags()
      ])
      setCategories(Array.isArray(catList) ? catList : [])
      setTags(Array.isArray(tagList) ? tagList : [])
    } catch (err) {
      toast.error(err.message || "Unable to load taxonomy")
    } finally {
      setLoading(false)
    }
  }, [cmsApi, toast])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadTaxonomy())
    return () => { void timer }
  }, [loadTaxonomy])

  async function handleCreateCategory(event) {
    event.preventDefault()
    if (!catName.trim()) return
    setCreatingCat(true)
    try {
      await cmsApi.createCategory({
        name: catName.trim(),
        ...(catSlug.trim() ? { slug: catSlug.trim() } : {}),
        description: catDesc.trim()
      })
      setCatName("")
      setCatSlug("")
      setCatDesc("")
      toast.success("Category created.")
      await loadTaxonomy()
    } catch (err) {
      toast.error(err.message || "Unable to create category")
    } finally {
      setCreatingCat(false)
    }
  }

  async function handleUpdateCategory() {
    if (!editCat || !editCatName.trim()) return
    setSavingCat(true)
    try {
      await cmsApi.updateCategory(editCat.id, {
        name: editCatName.trim(),
        slug: editCatSlug.trim(),
        description: editCatDesc.trim()
      })
      setEditCat(null)
      toast.success("Category updated.")
      await loadTaxonomy()
    } catch (err) {
      toast.error(err.message || "Unable to update category")
    } finally {
      setSavingCat(false)
    }
  }

  async function handleCreateTag(event) {
    event.preventDefault()
    if (!tagName.trim()) return
    setCreatingTag(true)
    try {
      await cmsApi.createTag({
        name: tagName.trim(),
        ...(tagSlug.trim() ? { slug: tagSlug.trim() } : {})
      })
      setTagName("")
      setTagSlug("")
      toast.success("Tag created.")
      await loadTaxonomy()
    } catch (err) {
      toast.error(err.message || "Unable to create tag")
    } finally {
      setCreatingTag(false)
    }
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Categories & Tags | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">TAXONOMY & ROUTING</p>
          <h1 className="cms-page-title">Categories & Tags</h1>
          <p className="cms-page-subtitle">
            Organize editorial beats cleanly without breaking existing category URL slugs.
          </p>
        </div>
      </div>

      <div className="cms-two-col">
        <section className="cms-card cms-stack">
          <h2 className="cms-card-title">Categories ({categories.length})</h2>

          {canManageCategories && (
            <form className="cms-stack" style={{ gap: "0.6rem" }} onSubmit={handleCreateCategory}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
                <input
                  type="text"
                  className="cms-input"
                  placeholder="Category name"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  required
                />
                <input
                  type="text"
                  className="cms-input"
                  placeholder="Optional slug (auto if blank)"
                  value={catSlug}
                  onChange={(e) => setCatSlug(e.target.value)}
                />
              </div>
              <input
                type="text"
                className="cms-input"
                placeholder="Description"
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
              />
              <div>
                <button type="submit" className="cms-btn cms-btn-gold cms-btn-sm" disabled={creatingCat}>
                  {creatingCat ? "Creating..." : "Create Category"}
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="cms-skeleton" style={{ height: "160px" }} />
          ) : (
            <div className="cms-table-wrap">
              <table className="cms-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Slug</th>
                    <th>Articles</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.map((cat) => (
                    <tr key={cat.id}>
                      <td>
                        <strong>{cat.name}</strong>
                        {cat.description && <span className="cms-slug-sub">{cat.description}</span>}
                      </td>
                      <td><code>{cat.slug}</code></td>
                      <td>{cat.articleCount ?? 0}</td>
                      <td>
                        {canManageCategories && (
                          <button
                            type="button"
                            className="cms-btn cms-btn-secondary cms-btn-sm"
                            onClick={() => {
                              setEditCat(cat)
                              setEditCatName(cat.name)
                              setEditCatSlug(cat.slug)
                              setEditCatDesc(cat.description || "")
                            }}
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="cms-card cms-stack">
          <h2 className="cms-card-title">Tags ({tags.length})</h2>

          {canManageTags && (
            <form className="cms-stack" style={{ gap: "0.6rem" }} onSubmit={handleCreateTag}>
              <input
                type="text"
                className="cms-input"
                placeholder="New tag name"
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                required
              />
              <input
                type="text"
                className="cms-input"
                placeholder="Optional tag slug"
                value={tagSlug}
                onChange={(e) => setTagSlug(e.target.value)}
              />
              <div>
                <button type="submit" className="cms-btn cms-btn-primary cms-btn-sm" disabled={creatingTag}>
                  {creatingTag ? "Adding..." : "Create Tag"}
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="cms-skeleton" style={{ height: "160px" }} />
          ) : (
            <div className="cms-chip-list">
              {tags.map((tag) => (
                <span key={tag.id} className="cms-badge cms-badge-neutral">
                  #{tag.name} ({tag.articleCount ?? 0})
                </span>
              ))}
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(editCat)}
        title="Edit Category"
        confirmLabel="Save Category"
        busy={savingCat}
        onConfirm={handleUpdateCategory}
        onCancel={() => setEditCat(null)}
      >
        <div className="cms-stack" style={{ gap: "0.7rem" }}>
          <div className="cms-field">
            <label htmlFor="edit-cat-name">Name</label>
            <input
              id="edit-cat-name"
              type="text"
              className="cms-input"
              value={editCatName}
              onChange={(e) => setEditCatName(e.target.value)}
            />
          </div>
          <div className="cms-field">
            <label htmlFor="edit-cat-slug">Slug</label>
            <input
              id="edit-cat-slug"
              type="text"
              className="cms-input"
              value={editCatSlug}
              onChange={(e) => setEditCatSlug(e.target.value)}
            />
          </div>
          <div className="cms-field">
            <label htmlFor="edit-cat-desc">Description</label>
            <textarea
              id="edit-cat-desc"
              rows={2}
              className="cms-textarea"
              value={editCatDesc}
              onChange={(e) => setEditCatDesc(e.target.value)}
            />
          </div>
        </div>
      </ConfirmDialog>
    </div>
  )
}

export default CmsTaxonomyPage
