import { Suspense, lazy } from "react"
import { Navigate, Route, Routes } from "react-router-dom"

const MainLayout = lazy(() => import("./layouts/MainLayout"))
const Home = lazy(() => import("./pages/Home"))
const CategoryPage = lazy(() => import("./pages/CategoryPage"))
const ArticlePage = lazy(() => import("./pages/ArticlePage"))
const SearchPage = lazy(() => import("./pages/SearchPage"))
const NotFound = lazy(() => import("./pages/NotFound"))
const GetFeatured = lazy(() => import("./pages/GetFeatured"))
const AboutUs = lazy(() => import("./components/aboutus"))
const Contact = lazy(() => import("./pages/Contact"))
const Advertise = lazy(() => import("./pages/Advertise"))
const Policies = lazy(() => import("./pages/Policies"))
const LoginPage = lazy(() => import("./pages/LoginPage"))
const AcceptInvitationPage = lazy(() => import("./pages/AcceptInvitationPage"))
const ProtectedRoute = lazy(() => import("./components/ProtectedRoute"))

const CmsLayout = lazy(() => import("./components/cms/CmsLayout"))
const CmsDashboardPage = lazy(() => import("./pages/cms/CmsDashboardPage"))
const CmsArticlesPage = lazy(() => import("./pages/cms/CmsArticlesPage"))
const CmsArticleEditorPage = lazy(() => import("./pages/cms/CmsArticleEditorPage"))
const CmsReviewDeskPage = lazy(() => import("./pages/cms/CmsReviewDeskPage"))
const CmsSubmissionsPage = lazy(() => import("./pages/cms/CmsSubmissionsPage"))
const CmsUsersPage = lazy(() => import("./pages/cms/CmsUsersPage"))
const CmsInvitationsPage = lazy(() => import("./pages/cms/CmsInvitationsPage"))
const CmsMediaPage = lazy(() => import("./pages/cms/CmsMediaPage"))
const CmsTaxonomyPage = lazy(() => import("./pages/cms/CmsTaxonomyPage"))
const CmsSettingsPage = lazy(() => import("./pages/cms/CmsSettingsPage"))
const CmsProfilePage = lazy(() => import("./pages/cms/CmsProfilePage"))

function RouteFallback() {
  return (
    <div className="route-fallback" role="status" aria-live="polite">
      Loading page...
    </div>
  )
}

function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route
          element={(
            <ProtectedRoute requiredPermissions={["articles.read.own", "articles.read"]}>
              <CmsLayout />
            </ProtectedRoute>
          )}
        >
          <Route
            path="/admin"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]}>
                <CmsDashboardPage mode="admin" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/articles"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["articles.read"]}>
                <CmsArticlesPage mode="admin" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/articles/new"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["articles.create"]}>
                <CmsArticleEditorPage mode="admin" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/articles/:id/edit"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["articles.read"]}>
                <CmsArticleEditorPage mode="admin" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/review"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["articles.review", "articles.publish"]}>
                <CmsReviewDeskPage />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/users"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["users.read"]}>
                <CmsUsersPage />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/invitations"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["invitations.create", "invitations.read"]}>
                <CmsInvitationsPage />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/media"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["media.manage.own", "settings.manage"]}>
                <CmsMediaPage mode="admin" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/categories"
            element={(
              <ProtectedRoute requiredRoles={["admin", "editor"]} requiredPermissions={["categories.manage", "tags.manage"]}>
                <CmsTaxonomyPage />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/admin/settings"
            element={(
              <ProtectedRoute requiredRoles={["admin"]} requiredPermissions={["settings.manage", "audit.read"]}>
                <CmsSettingsPage />
              </ProtectedRoute>
            )}
          />

          <Route
            path="/workspace"
            element={<CmsDashboardPage mode="writer" />}
          />
          <Route
            path="/workspace/articles"
            element={<CmsArticlesPage mode="writer" />}
          />
          <Route
            path="/workspace/articles/new"
            element={(
              <ProtectedRoute requiredPermissions={["articles.create"]}>
                <CmsArticleEditorPage mode="writer" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/workspace/articles/:id/edit"
            element={<CmsArticleEditorPage mode="writer" />}
          />
          <Route
            path="/workspace/submissions"
            element={<CmsSubmissionsPage />}
          />
          <Route
            path="/workspace/media"
            element={(
              <ProtectedRoute requiredPermissions={["media.manage.own"]}>
                <CmsMediaPage mode="writer" />
              </ProtectedRoute>
            )}
          />
          <Route
            path="/workspace/profile"
            element={<CmsProfilePage />}
          />
        </Route>

        <Route element={<MainLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
          <Route path="/flash-view" element={<Navigate to="/category/flash-view" replace />} />
          <Route path="/metrics" element={<Navigate to="/category/metrics" replace />} />
          <Route path="/funding" element={<Navigate to="/category/funding" replace />} />
          <Route path="/founders" element={<Navigate to="/category/founders" replace />} />
          <Route path="/companies" element={<Navigate to="/category/companies" replace />} />
          <Route path="/library" element={<Navigate to="/category/library" replace />} />
          <Route path="/article/:slug" element={<ArticlePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/get-featured" element={<GetFeatured />} />
          <Route path="/about" element={<Navigate to="/about-us" replace />} />
          <Route path="/aboutus" element={<Navigate to="/about-us" replace />} />
          <Route path="/about-us" element={<AboutUs />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/advertise" element={<Advertise />} />
          <Route path="/privacy" element={<Policies />} />
          <Route path="/cookies" element={<Navigate to="/privacy" replace />} />
          <Route path="/editorial-policy" element={<Policies />} />
          <Route path="/disclaimer" element={<Policies />} />
          <Route path="/terms" element={<Policies />} />
          <Route path="/category/:categorySlug" element={<CategoryPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  )
}

export default App
