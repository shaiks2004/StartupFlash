const { categoryRepository } = require("../repositories/category.repository")

function createCategoryService(repository = categoryRepository) {
  return {
    async listCategories() {
      const rows = await repository.listCategories()
      return rows.map((row) => {
        const articleCount = Number(row.article_count)
        if (!Number.isSafeInteger(articleCount) || articleCount < 0) {
          throw new Error("Category article count is invalid")
        }
        return {
          id: row.id,
          legacyWpTermId: row.legacy_wp_term_id,
          name: row.name,
          slug: row.slug,
          description: row.description,
          articleCount
        }
      })
    }
  }
}

const categoryService = createCategoryService()

module.exports = { categoryService, createCategoryService }
