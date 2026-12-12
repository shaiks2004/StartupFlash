function createNeonSubmissionStore(query) {
  if (typeof query !== "function") {
    throw new TypeError("A database query function is required")
  }

  return {
    async subscribe(email) {
      const result = await query(
        `INSERT INTO newsletter_subscriptions (email, terms_accepted)
         VALUES ($1, TRUE)
         ON CONFLICT ((lower(email))) DO NOTHING
         RETURNING id`,
        [email]
      )
      return result.rowCount > 0 ? "created" : "existing"
    },

    async saveFeatured(submission) {
      await query(
        `INSERT INTO featured_submissions (
           first_name,
           last_name,
           email,
           phone,
           company_name,
           website,
           linkedin,
           category,
           description,
           terms_accepted
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)`,
        [
          submission.firstName,
          submission.lastName,
          submission.email,
          submission.phone,
          submission.companyName,
          submission.website,
          submission.linkedin,
          submission.category,
          submission.description
        ]
      )
    }
  }
}

module.exports = {
  createNeonSubmissionStore
}
