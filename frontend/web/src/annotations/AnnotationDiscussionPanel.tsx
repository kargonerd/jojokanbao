import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { IoArrowUndoOutline, IoThumbsUp, IoThumbsUpOutline, IoTrashOutline } from "react-icons/io5";
import { CommentVisibilityControl } from "./CommentVisibilityControl";
import { DeleteUnderlineIcon } from "./AnnotationMarkPopover";
import { ANNOTATION_REPORT_LABELS, sortAnnotationComments, type AnnotationReportReason, type AnnotationThread, type AnnotationVisibility } from "./types";
import "./annotations.css";

interface AnnotationDiscussionPanelProps {
  thread: AnnotationThread;
  currentUserId: string;
  onClose: () => void;
  onComment: (body: string, parentCommentId?: string, visibility?: AnnotationVisibility) => Promise<unknown>;
  onReport: (commentId: string, reason: AnnotationReportReason, details?: string) => Promise<unknown>;
  onLike: (commentId: string, liked: boolean) => Promise<unknown>;
  onDeleteMark?: () => Promise<unknown>;
  onDeleteComment?: (commentId: string) => Promise<unknown>;
}

function displayTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function visibleViewport() {
  return { top: window.visualViewport?.offsetTop ?? 0, height: window.visualViewport?.height ?? window.innerHeight };
}

export function AnnotationDiscussionPanel({ thread, currentUserId, onClose, onComment, onReport, onLike, onDeleteMark, onDeleteComment }: AnnotationDiscussionPanelProps) {
  const [viewport, setViewport] = useState(visibleViewport);
  const [draft, setDraft] = useState("");
  const [visibility, setVisibility] = useState<AnnotationVisibility>("public");
  const [replyTo, setReplyTo] = useState<string>();
  const [reporting, setReporting] = useState<string>();
  const [reportReason, setReportReason] = useState<AnnotationReportReason>("spam");
  const [reportDetails, setReportDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pendingLikes = useRef(new Set<string>());
  const [liking, setLiking] = useState<Set<string>>(new Set());
  const reply = thread.comments.find((comment) => comment.id === replyTo);
  const underlineCount = Math.max(0, Math.trunc(thread.underlineCount ?? 1));
  const deleting = useRef(false);
  const [removing, setRemoving] = useState(false);
  const [deletingCommentId, setDeletingCommentId] = useState<string>();

  async function removeComment(commentId: string) {
    if (!onDeleteComment || deletingCommentId) return;
    setDeletingCommentId(commentId);
    setNotice("");
    try {
      await onDeleteComment(commentId);
      setNotice("已删除想法。");
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "删除失败，请重试。");
    } finally {
      setDeletingCommentId(undefined);
    }
  }

  async function removeMark() {
    if (!onDeleteMark || !thread.underlinedByMe || deleting.current) return;
    deleting.current = true;
    setRemoving(true);
    setNotice("");
    try {
      await onDeleteMark();
      setNotice("已删除划线，想法已保留。");
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "删除失败，请重试。");
    } finally {
      deleting.current = false;
      setRemoving(false);
    }
  }

  async function changeLike(commentId: string, liked: boolean) {
    if (pendingLikes.current.has(commentId)) return;
    pendingLikes.current.add(commentId);
    setLiking(new Set(pendingLikes.current));
    setNotice("");
    try {
      await onLike(commentId, liked);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "点赞暂时失败，请重试。");
    } finally {
      pendingLikes.current.delete(commentId);
      setLiking(new Set(pendingLikes.current));
    }
  }

  useLayoutEffect(() => {
    const visual = window.visualViewport;
    const measure = () => setViewport(visibleViewport());
    measure();
    visual?.addEventListener("resize", measure);
    visual?.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    return () => {
      visual?.removeEventListener("resize", measure);
      visual?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, []);

  async function submitComment() {
    if (!draft.trim() || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await onComment(draft.trim(), replyTo, visibility);
      setDraft("");
      setReplyTo(undefined);
      setVisibility("public");
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function submitReport(commentId: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      await onReport(commentId, reportReason, reportDetails);
      setReporting(undefined);
      setReportDetails("");
      setNotice("举报已提交，管理员会在 Workbench 中审核。");
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="annotation-panel-backdrop" aria-label="关闭划线详情" onClick={onClose} />
    <aside className="annotation-panel" aria-label="划线详情" style={{
      "--annotation-viewport-top": `${viewport.top}px`,
      "--annotation-viewport-height": `${viewport.height}px`,
    } as CSSProperties}>
      <header className="annotation-panel__header">
        <div><span>{thread.contentTitle}</span><h2>划线</h2></div>
        <button type="button" onClick={onClose} aria-label="关闭划线详情">×</button>
      </header>

      <div className="annotation-panel__body">
      <section className="annotation-highlight-summary" aria-label="划线原文">
        <span className="annotation-highlight-summary__quote" aria-hidden="true">“</span>
        <blockquote aria-label="划线原文内容" tabIndex={0}>{thread.quote}</blockquote>
        {underlineCount > 0 || (thread.underlinedByMe && onDeleteMark) ? (
          <div className="annotation-panel__meta">
            {underlineCount > 0 ? <b><i aria-hidden="true" />{underlineCount} 人划线</b> : null}
            {thread.underlinedByMe && onDeleteMark ? <button type="button" className="annotation-delete-mark" disabled={removing} onClick={() => void removeMark()}><DeleteUnderlineIcon />{removing ? "删除中…" : "删除划线"}</button> : null}
          </div>
        ) : null}
      </section>

      <div className="annotation-comments__heading"><span>想法</span><b>{thread.comments.length}</b><small>按点赞排序</small></div>

      <ol className="annotation-comments">
        {sortAnnotationComments(thread.comments).map((comment) => {
          const parent = thread.comments.find((candidate) => candidate.id === comment.parentCommentId);
          return (
            <li key={comment.id}>
              <div className="annotation-comment__byline"><span><b>{comment.authorName}</b>{comment.visibility === "private" ? <em>仅自己可见</em> : null}</span><time>{displayTime(comment.createdAt)}</time></div>
              {parent ? <small>回复 {parent.authorName}</small> : null}
              <p>{comment.body}</p>
              {comment.visibility !== "private" || (comment.authorId === currentUserId && onDeleteComment) ? (
                <div className="annotation-comment__actions">
                  {comment.visibility !== "private" ? <>
                    <button type="button" className="annotation-comment__like" aria-pressed={Boolean(comment.likedByMe)}
                      aria-label={`${comment.likedByMe ? "取消点赞" : "点赞"}，${comment.likeCount ?? 0} 个赞`}
                      disabled={liking.has(comment.id)} onClick={() => void changeLike(comment.id, !comment.likedByMe)}>
                      {comment.likedByMe ? <IoThumbsUp aria-hidden="true" /> : <IoThumbsUpOutline aria-hidden="true" />}
                      <span>{comment.likeCount ?? 0}</span>
                    </button>
                    <button type="button" aria-label="回复" title="回复" onClick={() => { setReplyTo(comment.id); setReporting(undefined); }}>
                      <IoArrowUndoOutline aria-hidden="true" />
                      <span>回复</span>
                    </button>
                    {comment.authorId !== currentUserId ? (
                      <button type="button" disabled={comment.reportedByMe} onClick={() => { setReporting(comment.id); setReplyTo(undefined); }}>
                        {comment.reportedByMe ? "已举报" : "举报"}
                      </button>
                    ) : null}
                  </> : null}
                  {comment.authorId === currentUserId && onDeleteComment ? (
                    <button type="button" className="annotation-comment__delete" aria-label="删除想法" title="删除想法" disabled={deletingCommentId === comment.id} onClick={() => void removeComment(comment.id)}>
                      <IoTrashOutline aria-hidden="true" />
                      <span>{deletingCommentId === comment.id ? "删除中…" : "删除"}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {reporting === comment.id ? (
                <div className="annotation-report-form">
                  <div className="annotation-report-form__heading">选择原因</div>
                  <div className="annotation-report-reasons" role="radiogroup" aria-label="举报原因">
                    {Object.entries(ANNOTATION_REPORT_LABELS).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={reportReason === value}
                        onClick={() => setReportReason(value as AnnotationReportReason)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="annotation-report-form__details">
                    <textarea rows={2} value={reportDetails} maxLength={1000} onChange={(event) => setReportDetails(event.target.value)} placeholder="补充说明（选填）" />
                  </div>
                  <div className="annotation-report-form__actions"><button type="button" onClick={() => setReporting(undefined)}>取消</button><button type="button" disabled={busy} onClick={() => void submitReport(comment.id)}>提交举报</button></div>
                </div>
              ) : null}
            </li>
          );
        })}
        {thread.comments.length === 0 ? <li className="annotation-comments__empty">还没有想法。</li> : null}
      </ol>
      </div>

      <footer className="annotation-composer">
        {reply ? <div className="annotation-composer__reply">回复 {reply.authorName}<button type="button" onClick={() => setReplyTo(undefined)}>取消</button></div> : null}
        <div className="annotation-composer__field">
          <textarea className="annotation-composer__input" rows={2} value={draft} maxLength={2000} onChange={(event) => setDraft(event.target.value)} placeholder="写下你的想法……" />
        </div>
        <div className="annotation-composer__toolbar">
          <CommentVisibilityControl value={visibility} onChange={setVisibility} disabled={busy} />
          <button type="button" disabled={busy || !draft.trim()} onClick={() => void submitComment()}>{busy ? "保存中…" : "发表想法"}</button>
        </div>
        {notice ? <p role="status">{notice}</p> : null}
      </footer>
    </aside>
  </>;
}
