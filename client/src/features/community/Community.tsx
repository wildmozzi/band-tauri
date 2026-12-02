import { CommunityView } from './components/CommunityView'
import { useCommunityFeed } from './useCommunityFeed'

/** 커뮤니티 목록: 거르기·글 목록·좋아요(useCommunityFeed)를 화면(components/CommunityView)에 잇는다 */
export function Community() {
  return <CommunityView feed={useCommunityFeed()} />
}
