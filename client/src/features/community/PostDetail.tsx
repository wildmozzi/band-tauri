import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { PostDetailView } from './components/PostDetailView'
import { usePostDetail } from './usePostDetail'

/** 게시물 상세: 주소의 글(usePostDetail)과 삭제 확인 대화상자를 화면(components/PostDetailView)에 잇는다 */
export function PostDetail() {
  const { postId } = useParams<{ postId: string }>()
  const { user } = useAuth()
  const detail = usePostDetail(postId, user)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const confirmDelete = async () => {
    await detail.deletePost()
    setDeleteOpen(false)
  }

  return (
    <PostDetailView
      detail={detail}
      user={user}
      deleteOpen={deleteOpen}
      onOpenDelete={() => setDeleteOpen(true)}
      onCloseDelete={() => setDeleteOpen(false)}
      onConfirmDelete={confirmDelete}
    />
  )
}
