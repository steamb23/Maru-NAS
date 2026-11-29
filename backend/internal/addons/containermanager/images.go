package containermanager

// imagesSection은 사이드바의 이미지 구역이다(sections.go). 아직 목록 읽기와 조작이 없다. 조작 이름은 image-로 시작한다.
var imagesSection = section{
	// 이미지 받기 작업(jobs.KindImagePull)이 이 애드온의 허용 목록으로 시작한다.
	Write: []string{"Compose.doDockerImageCmd"},
}
