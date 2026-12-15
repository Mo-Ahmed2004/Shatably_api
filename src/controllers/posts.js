import * as postService from '../services/posts.js';

// Lists
export const listPosts = async (req, res) => {
  const data = await postService.listPosts(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const listRecommended = async (req, res) => {
  const data = await postService.listRecommended(req.user);
  res.status(200).json({ status: 'success', data });
};

// Create & details
export const createPost = async (req, res) => {
  const post = await postService.createPost(req.user, req.body, req.files);
  res.status(201).json({ status: 'success', data: { post } });
};

export const getPost = async (req, res) => {
  const data = await postService.getPost(req.user, req.params.postId);
  res.status(200).json({ status: 'success', data });
};

// Edit & status
export const updatePost = async (req, res) => {
  const post = await postService.updatePost(req.user, req.params.postId, req.body);
  res.status(200).json({ status: 'success', data: { post } });
};

export const changeStatus = async (req, res) => {
  const post = await postService.changeStatus(req.user, req.params.postId, req.body);
  res.status(200).json({ status: 'success', data: { post } });
};

// Photos
export const addPhotos = async (req, res) => {
  const post = await postService.addPhotos(req.user, req.params.postId, req.files);
  res.status(201).json({ status: 'success', data: { post } });
};

export const deletePhoto = async (req, res) => {
  await postService.deletePhoto(req.user, req.params.postId, req.params.photoId);
  res.status(204).send();
};
