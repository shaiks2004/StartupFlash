import { useEffect, useMemo, useState } from "react"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import Link from "@tiptap/extension-link"
import Image from "@tiptap/extension-image"
import Placeholder from "@tiptap/extension-placeholder"
import Youtube from "@tiptap/extension-youtube"
import { resolveMediaDeliveryUrl } from "../../services/api"
import { normalizeRichMediaUrls } from "../../utils/wp"
import MediaPickerModal from "./MediaPickerModal"

function countWords(html = "") {
  const plain = String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!plain) return 0
  return plain.split(" ").filter(Boolean).length
}

function RichTextEditor({
  initialHtml = "",
  readOnly = false,
  onChange
}) {
  const normalizedInitialHtml = useMemo(
    () => normalizeRichMediaUrls(initialHtml || ""),
    [initialHtml]
  )
  const [sourceMode, setSourceMode] = useState(false)
  const [sourceDraft, setSourceDraft] = useState(normalizedInitialHtml)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [linkUrl, setLinkUrl] = useState("")
  const [youtubeDialogOpen, setYoutubeDialogOpen] = useState(false)
  const [youtubeUrl, setYoutubeUrl] = useState("")
  const [mediaModalOpen, setMediaModalOpen] = useState(false)
  const [currentHtml, setCurrentHtml] = useState(normalizedInitialHtml)

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] }
      }),
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          rel: "noopener noreferrer nofollow"
        }
      }),
      Image.configure({
        HTMLAttributes: {
          loading: "lazy"
        }
      }),
      Placeholder.configure({
        placeholder: "Write the story body, analysis, quotes, and embedded media..."
      }),
      Youtube.configure({
        nocookie: true,
        width: 640,
        height: 360
      })
    ],
    editable: !readOnly,
    content: normalizedInitialHtml,
    onUpdate: ({ editor: activeEditor }) => {
      const html = activeEditor.getHTML()
      setCurrentHtml(html)
      onChange?.(html)
    }
  })

  useEffect(() => {
    if (!editor) return
    editor.setEditable(!readOnly)
  }, [editor, readOnly])

  const wordCount = useMemo(() => countWords(currentHtml), [currentHtml])
  const readMinutes = Math.max(1, Math.ceil(wordCount / 220))

  function applyLink(event) {
    event.preventDefault()
    if (!editor) return
    const trimmed = linkUrl.trim()
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run()
    } else if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
      editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run()
    }
    setLinkDialogOpen(false)
    setLinkUrl("")
  }

  function applyYoutube(event) {
    event.preventDefault()
    if (!editor) return
    const trimmed = youtubeUrl.trim()
    if (trimmed) {
      editor.commands.setYoutubeVideo({ src: trimmed })
    }
    setYoutubeDialogOpen(false)
    setYoutubeUrl("")
  }

  function insertSelectedMedia(media) {
    setMediaModalOpen(false)
    if (!editor || !media) return
    const safeUrl = resolveMediaDeliveryUrl(media.mediaUrl) || media.mediaUrl
    if (!safeUrl) return
    const captionText = (media.caption || "").trim()
    editor.chain().focus().setImage({
      src: safeUrl,
      alt: media.altText || "Article image",
      title: captionText || undefined
    }).run()
    if (captionText) {
      editor.chain().focus().insertContent(`<p><em>${captionText.replace(/</g, "&lt;")}</em></p>`).run()
    }
  }

  function insertCallout() {
    if (!editor) return
    editor
      .chain()
      .focus()
      .insertContent('<blockquote><p><strong>Key Takeaway:</strong> Add editorial insight or founder quote here.</p></blockquote>')
      .run()
  }

  function toggleSourceMode() {
    if (!editor) return
    if (!sourceMode) {
      setSourceDraft(editor.getHTML())
      setSourceMode(true)
    } else {
      editor.commands.setContent(sourceDraft, true)
      const html = editor.getHTML()
      setCurrentHtml(html)
      onChange?.(html)
      setSourceMode(false)
    }
  }

  return (
    <div className="cms-tiptap-shell">
      <div className="cms-tiptap-toolbar" role="toolbar" aria-label="Formatting options">
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("heading", { level: 1 }) ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          H1
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("heading", { level: 2 }) ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          H2
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("heading", { level: 3 }) ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          H3
        </button>
        <span className="cms-tool-sep" />
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("bold") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          Bold
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("italic") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          Italic
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("bulletList") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          Bullets
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("orderedList") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          Numbered
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("blockquote") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          Quote
        </button>
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode}
          onClick={insertCallout}
        >
          Callout
        </button>
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode}
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
        >
          Divider
        </button>
        <span className="cms-tool-sep" />
        <button
          type="button"
          className={`cms-tool-btn ${editor?.isActive("link") ? "is-active" : ""}`}
          disabled={readOnly || sourceMode}
          onClick={() => {
            setLinkUrl(editor?.getAttributes("link")?.href || "https://")
            setLinkDialogOpen(true)
          }}
        >
          Link
        </button>
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode}
          onClick={() => setMediaModalOpen(true)}
        >
          Insert Image
        </button>
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode}
          onClick={() => {
            setYoutubeUrl("")
            setYoutubeDialogOpen(true)
          }}
        >
          YouTube
        </button>
        <span className="cms-tool-sep" />
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode || !editor?.can().undo()}
          onClick={() => editor?.chain().focus().undo().run()}
        >
          Undo
        </button>
        <button
          type="button"
          className="cms-tool-btn"
          disabled={readOnly || sourceMode || !editor?.can().redo()}
          onClick={() => editor?.chain().focus().redo().run()}
        >
          Redo
        </button>
        <button
          type="button"
          className={`cms-tool-btn ${sourceMode ? "is-active" : ""}`}
          style={{ marginLeft: "auto" }}
          disabled={readOnly}
          onClick={toggleSourceMode}
        >
          {sourceMode ? "Visual Editor" : "HTML Source"}
        </button>
      </div>

      {sourceMode ? (
        <textarea
          className="cms-textarea"
          style={{ minHeight: "420px", border: "none", borderRadius: 0, fontFamily: "monospace" }}
          value={sourceDraft}
          readOnly={readOnly}
          onChange={(e) => {
            setSourceDraft(e.target.value)
            setCurrentHtml(e.target.value)
            onChange?.(e.target.value)
          }}
        />
      ) : (
        <div className="cms-tiptap-editor">
          <EditorContent editor={editor} />
        </div>
      )}

      <div className="cms-editor-metrics">
        <span>{wordCount} words · ~{readMinutes} min read</span>
        <span>{readOnly ? "Read-only preview" : "Formatted editorial HTML"}</span>
      </div>

      {linkDialogOpen && (
        <div className="cms-modal-backdrop" role="dialog" aria-modal="true" onClick={() => setLinkDialogOpen(false)}>
          <form className="cms-modal-card" onClick={(e) => e.stopPropagation()} onSubmit={applyLink}>
            <div className="cms-modal-header">
              <h2>Insert or Edit Link</h2>
              <button type="button" className="cms-icon-btn" onClick={() => setLinkDialogOpen(false)}>×</button>
            </div>
            <div className="cms-modal-body cms-field">
              <label htmlFor="cms-link-input">Destination URL (leave blank to remove link)</label>
              <input
                id="cms-link-input"
                type="url"
                className="cms-input"
                placeholder="https://example.com or /articles/slug"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
              />
            </div>
            <div className="cms-modal-footer">
              <button type="button" className="cms-btn cms-btn-secondary" onClick={() => setLinkDialogOpen(false)}>Cancel</button>
              <button type="submit" className="cms-btn cms-btn-primary">Apply Link</button>
            </div>
          </form>
        </div>
      )}

      {youtubeDialogOpen && (
        <div className="cms-modal-backdrop" role="dialog" aria-modal="true" onClick={() => setYoutubeDialogOpen(false)}>
          <form className="cms-modal-card" onClick={(e) => e.stopPropagation()} onSubmit={applyYoutube}>
            <div className="cms-modal-header">
              <h2>Embed YouTube Video</h2>
              <button type="button" className="cms-icon-btn" onClick={() => setYoutubeDialogOpen(false)}>×</button>
            </div>
            <div className="cms-modal-body cms-field">
              <label htmlFor="cms-yt-input">YouTube Video URL</label>
              <input
                id="cms-yt-input"
                type="url"
                className="cms-input"
                placeholder="https://www.youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                required
              />
            </div>
            <div className="cms-modal-footer">
              <button type="button" className="cms-btn cms-btn-secondary" onClick={() => setYoutubeDialogOpen(false)}>Cancel</button>
              <button type="submit" className="cms-btn cms-btn-primary">Embed Video</button>
            </div>
          </form>
        </div>
      )}

      <MediaPickerModal
        open={mediaModalOpen}
        title="Insert Inline Image"
        onSelect={insertSelectedMedia}
        onClose={() => setMediaModalOpen(false)}
      />
    </div>
  )
}

export default RichTextEditor
